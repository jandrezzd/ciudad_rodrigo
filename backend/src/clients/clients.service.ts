import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { asegurarProveedorPorRuc } from '../owners/proveedor-por-ruc';
import { asegurarObraDelCliente } from '../const-sites/obra-por-nombre';
import { CreateClientDto } from './DTOs/create-client.dto';
import { UpdateClientDto } from './DTOs/update-client.dto';

/**
 * undefined = no vino (no se toca); '' o espacios = se borra (null, para que
 * no choque con el índice único); si no, el valor sin espacios.
 */
const limpiarIdentificacion = (valor: unknown): string | null | undefined => {
  if (valor === undefined) return undefined;
  if (typeof valor !== 'string') return null;
  const limpio = valor.trim();
  return limpio ? limpio : null;
};

const validarFormatoRuc = (ruc: string | null | undefined) => {
  if (ruc && !/^\d{13}$/.test(ruc)) {
    throw new BadRequestException('EL RUC DEBE TENER 13 DÍGITOS');
  }
};

const validarFormatoCedula = (cedula: string | null | undefined) => {
  if (cedula && !/^\d{10}$/.test(cedula)) {
    throw new BadRequestException('LA CÉDULA DEBE TENER 10 DÍGITOS');
  }
};

/** Al menos RUC o cédula; un cliente público siempre con RUC (de él sale su proveedor). */
const validarIdentificacion = (
  ruc: string | null,
  cedula: string | null,
  type: string | null | undefined,
) => {
  if (!ruc && !cedula) {
    throw new BadRequestException('INGRESE EL RUC O LA CÉDULA DEL CLIENTE');
  }
  if (type === 'PUBLICO' && !ruc) {
    throw new BadRequestException('UN CLIENTE EXTERNO DEBE TENER RUC');
  }
};

@Injectable()
export class ClientsService {
  constructor(private prisma: PrismaService) {}

  /**
   * Crea el cliente junto con su obra (nombre = razón social) y, si es
   * público, su proveedor de vehículos con el mismo RUC. Todo o nada: así la
   * orden de venta ya encuentra lista la obra y el proveedor del cliente.
   */
  async create(data: CreateClientDto) {
    const type = data.type ?? 'PRIVADO';
    const ruc = limpiarIdentificacion(data.ruc) ?? null;
    const cedula = limpiarIdentificacion(data.cedula) ?? null;
    validarFormatoRuc(ruc);
    validarFormatoCedula(cedula);
    validarIdentificacion(ruc, cedula, type);

    try {
      return await this.prisma.$transaction(async (tx) => {
        const cliente = await tx.client.create({
          data: { ...data, ruc, cedula, name: data.name ?? '', type },
        });

        await asegurarObraDelCliente(tx, cliente.id, cliente.companyname);

        // validarIdentificacion ya garantiza el RUC de un cliente público.
        const proveedor =
          type === 'PUBLICO' && ruc
            ? await asegurarProveedorPorRuc(tx, ruc, cliente.companyname)
            : null;

        const completo = await tx.client.findUnique({
          where: { id: cliente.id },
          include: { constSites: { include: { constSite: true } } },
        });
        return { ...completo, proveedor };
      });
    } catch (error) {
      this.traducirDuplicado(error);
      throw error;
    }
  }

  findAll() {
    return this.prisma.client.findMany();
  }

  /**
   * El tipo (público/privado) no se cambia después de creado: de él dependen
   * su proveedor y los vehículos de sus órdenes. Si se corrige el RUC, se
   * corrige también en su proveedor (los vehículos siguen con el mismo).
   */
  async update(id: number, data: UpdateClientDto) {
    // El tipo nunca cambia; RUC y cédula se agregan abajo solo si cambian.
    const cambios: Prisma.ClientUpdateInput = { ...data };
    delete cambios.type;
    delete cambios.ruc;
    delete cambios.cedula;
    const rucEnviado = limpiarIdentificacion(data.ruc);
    const cedulaEnviada = limpiarIdentificacion(data.cedula);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const actual = await tx.client.findUnique({
          where: { id },
          select: { ruc: true, cedula: true, type: true },
        });
        if (!actual) throw new NotFoundException('EL CLIENTE NO EXISTE');

        // Solo se valida el formato de lo que cambia: hay clientes antiguos
        // con datos que no se deben bloquear al editar otro campo.
        if (rucEnviado !== undefined && rucEnviado !== actual.ruc) {
          validarFormatoRuc(rucEnviado);
          cambios.ruc = rucEnviado;
        }
        if (cedulaEnviada !== undefined && cedulaEnviada !== actual.cedula) {
          validarFormatoCedula(cedulaEnviada);
          cambios.cedula = cedulaEnviada;
        }
        const rucNuevo = 'ruc' in cambios ? (rucEnviado ?? null) : actual.ruc;
        validarIdentificacion(
          rucNuevo,
          'cedula' in cambios ? (cedulaEnviada ?? null) : actual.cedula,
          actual.type,
        );

        if (rucNuevo && actual.ruc && rucNuevo !== actual.ruc) {
          const proveedor = await tx.owner.findUnique({
            where: { ruc: actual.ruc },
            select: { id: true },
          });
          if (proveedor) {
            const ocupado = await tx.owner.findUnique({
              where: { ruc: rucNuevo },
              select: { id: true },
            });
            if (ocupado) {
              throw new ConflictException(
                'YA EXISTE OTRO PROVEEDOR CON ESE RUC',
              );
            }
            await tx.owner.update({
              where: { id: proveedor.id },
              data: { ruc: rucNuevo },
            });
          }
        }

        return tx.client.update({ where: { id }, data: cambios });
      });
    } catch (error) {
      this.traducirDuplicado(error);
      throw error;
    }
  }

  remove(id: number) {
    return this.prisma.client.update({
      where: { id },
      data: { isActive: false },
    });
  }

  /** RUC, cédula y razón social son únicos: sin esto el choque sale como un 500 genérico. */
  private traducirDuplicado(error: unknown) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      const campos = String(error.meta?.target ?? '');
      if (campos.includes('ruc')) {
        throw new ConflictException('YA EXISTE UN CLIENTE CON ESE RUC');
      }
      if (campos.includes('cedula')) {
        throw new ConflictException('YA EXISTE UN CLIENTE CON ESA CÉDULA');
      }
      if (campos.includes('companyname')) {
        throw new ConflictException(
          'YA EXISTE UN CLIENTE CON ESA RAZÓN SOCIAL',
        );
      }
      throw new ConflictException('YA EXISTE UN REGISTRO CON ESOS DATOS');
    }
  }
}
