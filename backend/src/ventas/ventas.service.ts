import { Injectable, NotFoundException, Logger } from '@nestjs/common';
import { Prisma, VentaOrigen } from '@prisma/client';
import * as path from 'path';
import { PrismaService } from '../prisma/prisma.service';
import { BusinessException } from '../common/business.exception';
import { siguienteCodigoVenta } from '../common/codigo-secuencial';
import { CreateVentaDto } from './DTOs/create-venta.dto';
import { CreateVentaWebDto } from './DTOs/create-venta-web.dto';
import { RegistrarVehiculoVentaDto } from './DTOs/registrar-vehiculo-venta.dto';
import { siguienteIdVehiculoExterno } from '../vehicles/id-vehiculo-externo';
import { UpdateVentaDto } from './DTOs/update-venta.dto';
import { QueryVentasDto } from './DTOs/query-ventas.dto';
import { VentasStockService } from './ventas-stock.service';
import { VentasOrdenesService } from './ventas-ordenes.service';

/** Lo que la grilla y el detalle necesitan siempre. */
const VENTA_INCLUDE = {
  cantera: {
    select: {
      id: true,
      nombre: true,
      materialProvider: { select: { id: true, razonsocial: true } },
    },
  },
  vehicle: {
    select: {
      id: true,
      vehicleid: true,
      plate: true,
      brand: true,
      model: true,
      // INTERNO / EXTERNO no se guarda en la venta: se lee de aquí. Duplicarlo
      // crearía dos fuentes que se contradicen si el vehículo se reclasifica.
      type: true,
      company: true,
      capacity: true,
    },
  },
  material: { select: { id: true, materialType: true } },
  user: { select: { id: true, name: true } },
  // El comprador es un cliente registrado. `comprador` guarda además su nombre
  // del momento, por si el cliente se renombra o se da de baja después.
  // `type` viaja para que la grilla distinga Interna (PRIVADO) de Externa
  // (PUBLICO) sin una consulta aparte.
  compradorCliente: {
    select: { id: true, name: true, companyname: true, ruc: true, type: true },
  },
  orden: {
    select: {
      id: true,
      codigo: true,
      empresaVendedora: true,
      transportista: { select: { id: true, name: true } },
    },
  },
  constSite: { select: { id: true, name: true } },
  transportista: { select: { id: true, name: true } },
} satisfies Prisma.VentaCanteraInclude;

/** Lo que el formulario "Registrar venta" necesita del vehículo. */
const VEHICULO_RAPIDO_SELECT = {
  id: true,
  vehicleid: true,
  plate: true,
  capacity: true,
  type: true,
} satisfies Prisma.VehicleSelect;

@Injectable()
export class VentasService {
  private readonly logger = new Logger(VentasService.name);

  constructor(
    private prisma: PrismaService,
    private stock: VentasStockService,
    private ordenes: VentasOrdenesService,
  ) {}

  private getRelativePath(filePath: string): string {
    return path.relative(process.cwd(), filePath).replace(/\\/g, '/');
  }

  /**
   * Resuelve el comprador de una venta. Los compradores son los clientes ya
   * registrados: no existe un catálogo aparte.
   *
   * No reintentable a propósito: reenviar la venta mil veces no va a hacer que
   * el cliente exista ni que vuelva a estar activo. Reintentarlo solo retrasaría
   * 72 horas el momento en que alguien se entera del problema.
   */
  private async resolverComprador(compradorId: number) {
    if (!Number.isInteger(compradorId) || compradorId <= 0) {
      throw new BusinessException(
        'COMPRADOR_REQUERIDO',
        'LA VENTA DEBE INDICAR A QUÉ CLIENTE SE LE VENDIÓ',
        false,
      );
    }

    const cliente = await this.prisma.client.findUnique({
      where: { id: compradorId },
      select: { id: true, companyname: true, isActive: true },
    });

    if (!cliente) {
      throw new BusinessException(
        'COMPRADOR_NOT_FOUND',
        'EL CLIENTE COMPRADOR NO EXISTE',
        false,
      );
    }

    if (!cliente.isActive) {
      throw new BusinessException(
        'COMPRADOR_INACTIVO',
        `EL CLIENTE ${cliente.companyname} ESTÁ DADO DE BAJA`,
        false,
      );
    }

    return cliente;
  }

  /**
   * Convierte una fecha suelta ("2026-09-30") en el instante que corresponde en
   * Ecuador (UTC-5), no en UTC.
   *
   * Sin esto, `hasta = 2026-09-30` se interpreta como medianoche UTC, que son
   * las 19:00 del día 29 en Ecuador: el filtro dejaba fuera casi todo el último
   * día del rango. Y `desde` colaba despachos de la tarde del día anterior.
   *
   * Un valor con hora explícita se respeta tal cual.
   */
  private limiteDelDia(valor: string, fin: boolean): Date {
    const soloFecha = /^\d{4}-\d{2}-\d{2}$/.test(valor);
    if (!soloFecha) return new Date(valor);

    return new Date(
      fin ? `${valor}T23:59:59.999-05:00` : `${valor}T00:00:00.000-05:00`,
    );
  }

  /**
   * Registra una venta enviada por la app.
   *
   * Es idempotente por `uuid`: la app lo genera al abrir el formulario, así que
   * un doble toque o un reenvío del worker caen en el mismo registro en vez de
   * duplicarlo. Aquí no existe el guard anti-duplicado de 10 minutos del flujo
   * de obra — no puede existir: el mismo QR de cantera se escanea decenas de
   * veces al día, una por camión que sale.
   */
  async create(
    userId: number,
    data: CreateVentaDto,
    files: any,
    origen: VentaOrigen = 'APP',
  ) {
    // Atajo para el reenvío: evita el trabajo de resolver QR, material y
    // vehículo, y sobre todo deja el log honesto (un reenvío no "registra"
    // nada). El upsert de abajo sigue siendo la garantía real ante dos envíos
    // simultáneos que pasen los dos por aquí.
    const yaRegistrada = await this.prisma.ventaCantera.findUnique({
      where: { uuid: data.uuid },
      include: VENTA_INCLUDE,
    });
    if (yaRegistrada) {
      this.logger.log(
        `Venta ${yaRegistrada.id}: reenvío del uuid ${data.uuid}, se devuelve la ya registrada`,
      );
      return yaRegistrada;
    }

    const qrcode = (data.qrcode ?? '').trim().toUpperCase();

    const ventaQr = await this.prisma.canteraVentaQr.findUnique({
      where: { qrcode },
      select: { canteraId: true, isActive: true },
    });

    if (!ventaQr) {
      // No reintentable: reenviarlo mil veces no va a hacer que el QR exista.
      throw new BusinessException(
        'VENTA_QR_NOT_FOUND',
        `EL QR ${qrcode} NO CORRESPONDE A NINGUNA CANTERA DE VENTA`,
        false,
      );
    }

    // Un punto de venta dado de baja NO invalida los despachos que ya ocurrieron.
    // Las ventas se acumulan días en el teléfono antes de subir: si en ese lapso
    // alguien desactiva el QR, rechazarlas las marcaría FAILED para siempre y el
    // dato se perdería. La baja vale hacia adelante — impide escanear, no borrar
    // lo ya registrado.
    if (!ventaQr.isActive) {
      this.logger.warn(
        `Venta ${data.uuid}: el QR ${qrcode} está dado de baja. Se acepta igual porque el despacho ya ocurrió.`,
      );
    }

    const ordenItemId =
      data.ordenItemId != null ? Number(data.ordenItemId) : null;

    // Si la venta pertenece a una orden, el material se deriva de esa línea
    // DENTRO de la transacción (resolverOrdenItem), no de este campo suelto.
    // Si no, sigue exactamente como hoy: se valida el material tecleado antes
    // de abrir la transacción.
    let materialId: number | null = null;
    if (ordenItemId == null) {
      if (data.materialId == null || data.materialId === '') {
        throw new BusinessException(
          'MATERIAL_REQUERIDO',
          'LA VENTA DEBE INDICAR EL MATERIAL O LA ORDEN',
          false,
        );
      }

      materialId = Number(data.materialId);
      const material = await this.prisma.material.findUnique({
        where: { id: materialId },
        select: { id: true },
      });
      if (!material) {
        throw new BusinessException(
          'MATERIAL_NOT_FOUND',
          'EL MATERIAL NO EXISTE',
          false,
        );
      }
    }

    // El comprador es un cliente registrado. A diferencia del vehículo, acá sí
    // se rechaza: el id lo eligió el supervisor de una lista que salió del
    // catálogo, así que si no resuelve es que el catálogo del teléfono quedó
    // viejo o el cliente se dio de baja — y eso hay que verlo, no adivinarlo.
    const comprador = await this.resolverComprador(Number(data.compradorId));

    // El vehículo puede no estar en el catálogo (externo recién dado de alta,
    // o teléfono sin sincronizar). No se rechaza: el camión ya salió, negar el
    // registro no lo devuelve a la cantera. Queda con vehicleId null y la web
    // lo muestra marcado para que un ADMIN lo complete.
    const vehicleIdText = data.vehicleIdText.trim();
    // La app envía la PLACA, que es lo que el supervisor lee en el camión. Se
    // sigue aceptando el ID interno porque las ventas viejas —y las que estén en
    // la cola de un teléfono sin actualizar— lo mandan así.
    const vehicle = await this.prisma.vehicle.findFirst({
      where: {
        OR: [
          { plate: { equals: vehicleIdText, mode: 'insensitive' } },
          { vehicleid: { equals: vehicleIdText, mode: 'insensitive' } },
        ],
      },
      select: {
        id: true,
        plate: true,
        driver: { select: { name: true } },
      },
    });

    if (!vehicle) {
      this.logger.warn(
        `Venta ${data.uuid}: vehículo "${vehicleIdText}" no encontrado en el catálogo. Se registra sin vincular.`,
      );
    }

    const fotos = {
      platePath: files?.plate?.[0]
        ? this.getRelativePath(files.plate[0].path)
        : null,
      materialPath: files?.material?.[0]
        ? this.getRelativePath(files.material[0].path)
        : null,
      driverPath: files?.driver?.[0]
        ? this.getRelativePath(files.driver[0].path)
        : null,
      vehiclePath: files?.vehicle?.[0]
        ? this.getRelativePath(files.vehicle[0].path)
        : null,
    };

    const m3 = Number(data.m3);

    // Transportista elegido en la app. No se rechaza la venta si no existe:
    // se descarta y se usa el de la orden.
    let transportistaEnviado: number | null = null;
    const transportistaIdApp = Number(data.transportistaId);
    if (transportistaIdApp > 0) {
      const transportista = await this.prisma.transportista.findUnique({
        where: { id: transportistaIdApp },
        select: { id: true },
      });
      if (transportista) {
        transportistaEnviado = transportista.id;
      } else {
        this.logger.warn(
          `Venta ${data.uuid}: transportista ${transportistaIdApp} no existe. Se usa el de la orden.`,
        );
      }
    }

    // La venta, la resolución de la orden y el descuento de stock se escriben
    // juntas o no se escribe ninguna: un despacho registrado que no consumió
    // saldo deja el stock mintiendo, y es un error que nadie detecta hasta que
    // falta material.
    let avisoBajoStockOrdenItemId: number | undefined;

    const venta = await this.prisma.$transaction(async (tx) => {
      let ordenId: number | null = null;
      let constSiteId: number | null = null;

      if (ordenItemId != null) {
        const resuelto = await this.ordenes.resolverOrdenItem(
          tx,
          ordenItemId,
          m3,
        );
        ordenId = resuelto.ordenId;
        constSiteId = resuelto.constSiteId;
        materialId = resuelto.materialId;
        avisoBajoStockOrdenItemId = resuelto.avisoBajoStockOrdenItemId;
      }

      // Sin transportista enviado (app vieja), el de la orden.
      let transportistaId = transportistaEnviado;
      if (transportistaId == null && ordenId != null) {
        const orden = await tx.ventaOrden.findUnique({
          where: { id: ordenId },
          select: { transportistaId: true },
        });
        transportistaId = orden?.transportistaId ?? null;
      }

      // El código se genera solo si la venta es nueva: un reenvío de la app no
      // debe consumir un número del correlativo.
      const yaExiste = await tx.ventaCantera.findUnique({
        where: { uuid: data.uuid },
        select: { id: true },
      });
      const codigo = yaExiste
        ? undefined
        : await siguienteCodigoVenta(tx, new Date(data.capturedAt));

      // `update: {}` es lo que hace idempotente el reenvío: si el uuid ya existe
      // se devuelve el registro tal como quedó, sin pisarlo con datos repetidos.
      const registrada = await tx.ventaCantera.upsert({
        where: { uuid: data.uuid },
        create: {
          uuid: data.uuid,
          codigo,
          userId,
          canteraId: ventaQr.canteraId,
          qrcode,
          vehicleId: vehicle?.id ?? null,
          vehicleIdText,
          plate: vehicle?.plate ?? null,
          driverName: vehicle?.driver?.name ?? null,
          materialId: materialId!,
          m3,
          compradorId: comprador.id,
          // La copia la escribe el servidor desde el cliente, no la app: así el
          // nombre guardado no depende de lo que el teléfono haya mandado.
          comprador: comprador.companyname,
          observation: data.observation ?? null,
          lat: data.lat != null ? Number(data.lat) : null,
          lng: data.lng != null ? Number(data.lng) : null,
          capturedAt: new Date(data.capturedAt),
          ordenId,
          ordenItemId,
          constSiteId,
          transportistaId,
          origen,
          ...fotos,
        },
        update: {},
        include: VENTA_INCLUDE,
      });

      await this.stock.registrarSalida(tx, {
        ventaId: registrada.id,
        canteraId: registrada.canteraId,
        materialId: registrada.materialId,
        m3: registrada.m3,
        capturedAt: registrada.capturedAt,
      });

      if (ordenId != null) {
        await this.ordenes.recalcularEstadoOrden(tx, ordenId);
      }

      return registrada;
    });

    this.logger.log(
      `Venta registrada${origen === 'WEB' ? ' desde la web' : ''} | ${venta.id} | cantera ${venta.canteraId} | ${vehicleIdText} | ${venta.m3} m3 | usuario ${userId}`,
    );

    // Sin await: la venta ya quedó registrada, el aviso no debe demorarla.
    if (avisoBajoStockOrdenItemId != null) {
      void this.ordenes.avisarBajoStockSiCorresponde(avisoBajoStockOrdenItemId);
    }

    return venta;
  }

  /**
   * Venta registrada a mano desde la web, para un vehículo que salió sin que
   * nadie lo registrara en la app. Pasa por el MISMO create() que la app: mismo
   * correlativo VEN, mismo descuento de la orden (con su control de cupo) y del
   * stock de la cantera. Solo cambia lo que la web no puede saber o no debe
   * decidir:
   * - el comprador sale de la orden, no del formulario;
   * - la fecha no puede ser futura (se registra después del despacho);
   * - el QR de la cantera tiene que estar activo (la app acepta uno dado de
   *   baja porque el despacho ya ocurrió offline; la web registra hoy).
   */
  async createWeb(userId: number, data: CreateVentaWebDto, files: any) {
    const capturedAt = new Date(data.capturedAt);
    // Margen de 5 minutos por diferencia de reloj entre el navegador y el servidor.
    if (capturedAt.getTime() > Date.now() + 5 * 60_000) {
      throw new BusinessException(
        'FECHA_FUTURA',
        'LA FECHA DEL DESPACHO NO PUEDE SER FUTURA',
        false,
        400,
      );
    }

    const m3 = Number(data.m3);
    if (!(m3 > 0)) {
      throw new BusinessException(
        'M3_INVALIDO',
        'LOS M³ DESPACHADOS DEBEN SER MAYORES A CERO',
        false,
        400,
      );
    }

    // Placas sin guion y en mayúsculas, igual que en Vehículos.
    const placa = data.vehicleIdText.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    if (!placa) {
      throw new BusinessException(
        'PLACA_REQUERIDA',
        'INDIQUE LA PLACA DEL VEHÍCULO',
        false,
        400,
      );
    }

    const qrcode = data.qrcode.trim().toUpperCase();
    const ventaQr = await this.prisma.canteraVentaQr.findUnique({
      where: { qrcode },
      select: { isActive: true },
    });
    if (!ventaQr || !ventaQr.isActive) {
      throw new BusinessException(
        'VENTA_QR_INACTIVO',
        'LA CANTERA ELEGIDA NO ES UN PUNTO DE VENTA ACTIVO',
        false,
        400,
      );
    }

    const item = await this.prisma.ventaOrdenItem.findUnique({
      where: { id: Number(data.ordenItemId) },
      select: { orden: { select: { clientId: true } } },
    });
    if (!item) {
      throw new BusinessException(
        'ORDEN_ITEM_NOT_FOUND',
        'ESE MATERIAL NO PERTENECE A NINGUNA ORDEN',
        false,
        404,
      );
    }

    return this.create(
      userId,
      {
        uuid: data.uuid,
        capturedAt: capturedAt.toISOString(),
        qrcode,
        vehicleIdText: placa,
        m3: data.m3,
        ordenItemId: data.ordenItemId,
        compradorId: String(item.orden.clientId),
        transportistaId: data.transportistaId,
        observation: data.observation.trim(),
      },
      files,
      'WEB',
    );
  }

  /**
   * Vehículo nuevo desde "Registrar venta": solo placa y cubicaje. Si la placa
   * ya existe se devuelve ese vehículo (no se duplica ni se pisa su cubicaje).
   * Si no, se crea EXTERNO con su ID automático (TE-…), sin proveedor ni
   * empresa: esos datos se completan después en Vehículos.
   */
  async registrarVehiculoRapido(data: RegistrarVehiculoVentaDto) {
    const plate = data.plate.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    if (!/^[A-Z]{3}\d{3,4}$/.test(plate)) {
      throw new BusinessException(
        'PLACA_INVALIDA',
        'LA PLACA DEBE TENER 3 LETRAS Y 3 O 4 NÚMEROS, SIN GUION (ABC123 o ABC1234)',
        false,
        400,
      );
    }

    const existente = await this.prisma.vehicle.findUnique({
      where: { plate },
      select: VEHICULO_RAPIDO_SELECT,
    });
    if (existente) return existente;

    try {
      const creado = await this.prisma.$transaction(async (tx) =>
        tx.vehicle.create({
          data: {
            vehicleid: await siguienteIdVehiculoExterno(tx),
            plate,
            capacity: data.capacity,
            type: 'EXTERNO',
            observation: 'Creado desde Registrar venta: completar proveedor.',
          },
          select: VEHICULO_RAPIDO_SELECT,
        }),
      );
      this.logger.log(
        `Vehículo ${creado.vehicleid} (${plate}) creado desde Registrar venta`,
      );
      return creado;
    } catch (error) {
      // Dos registros de la misma placa a la vez: se usa el que ganó.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const otro = await this.prisma.vehicle.findUnique({
          where: { plate },
          select: VEHICULO_RAPIDO_SELECT,
        });
        if (otro) return otro;
      }
      throw error;
    }
  }

  /** Grilla web. Solo activas: el borrado es lógico. */
  async findAll(query: QueryVentasDto) {
    const where: Prisma.VentaCanteraWhereInput = { isActive: true };

    if (query.canteraId != null) where.canteraId = query.canteraId;
    if (query.vehicleId != null) where.vehicleId = query.vehicleId;
    if (query.materialId != null) where.materialId = query.materialId;
    if (query.ordenId != null) where.ordenId = query.ordenId;
    if (query.compradorId != null) where.compradorId = query.compradorId;

    // Se filtra por capturedAt, la hora real del despacho. Filtrar por createdAt
    // dejaría fuera de "hoy" una venta que salió hoy y se sincronizó mañana.
    if (query.desde || query.hasta) {
      where.capturedAt = {};
      if (query.desde)
        where.capturedAt.gte = this.limiteDelDia(query.desde, false);
      if (query.hasta)
        where.capturedAt.lte = this.limiteDelDia(query.hasta, true);
    }

    const ventas = await this.prisma.ventaCantera.findMany({
      where,
      include: VENTA_INCLUDE,
      orderBy: { capturedAt: 'desc' },
    });

    return this.vincularVehiculosPendientes(ventas);
  }

  /**
   * Las ventas que se registraron con un vehículo fuera del catálogo quedan con
   * vehicleId null. Si después alguien registra ese vehículo —desde cualquier
   * pantalla: vehículos, órdenes, planificación—, aquí se vinculan solas y la
   * alerta desaparece de la grilla sin que un ADMIN tenga que corregirlas una
   * por una. Se busca igual que en create(): por placa o por ID interno.
   */
  private async vincularVehiculosPendientes<
    T extends Prisma.VentaCanteraGetPayload<{ include: typeof VENTA_INCLUDE }>,
  >(ventas: T[]): Promise<T[]> {
    const pendientes = ventas.filter((v) => v.vehicleId == null);
    if (pendientes.length === 0) return ventas;

    const textos = [
      ...new Set(pendientes.map((v) => v.vehicleIdText.trim().toUpperCase())),
    ];

    const vehiculos = await this.prisma.vehicle.findMany({
      where: {
        OR: [
          { plate: { in: textos, mode: 'insensitive' } },
          { vehicleid: { in: textos, mode: 'insensitive' } },
        ],
      },
      select: {
        ...VENTA_INCLUDE.vehicle.select,
        driver: { select: { name: true } },
      },
    });
    if (vehiculos.length === 0) return ventas;

    // La placa tiene prioridad: es lo que la app envía hoy.
    const porTexto = new Map<string, (typeof vehiculos)[number]>();
    for (const v of vehiculos) {
      porTexto.set(v.vehicleid.toUpperCase(), v);
    }
    for (const v of vehiculos) {
      porTexto.set(v.plate.toUpperCase(), v);
    }

    const vinculadas = new Map<number, (typeof vehiculos)[number]>();
    for (const venta of pendientes) {
      const vehiculo = porTexto.get(venta.vehicleIdText.trim().toUpperCase());
      if (vehiculo) vinculadas.set(venta.id, vehiculo);
    }
    if (vinculadas.size === 0) return ventas;

    const idsPorVehiculo = new Map<number, number[]>();
    for (const [ventaId, vehiculo] of vinculadas) {
      idsPorVehiculo.set(vehiculo.id, [
        ...(idsPorVehiculo.get(vehiculo.id) ?? []),
        ventaId,
      ]);
    }

    await this.prisma.$transaction(
      [...idsPorVehiculo].map(([vehicleId, ids]) => {
        const vehiculo = vehiculos.find((v) => v.id === vehicleId)!;
        return this.prisma.ventaCantera.updateMany({
          // vehicleId null de nuevo: si otra petición ya la vinculó, no se pisa.
          where: { id: { in: ids }, vehicleId: null },
          data: {
            vehicleId,
            plate: vehiculo.plate,
            driverName: vehiculo.driver?.name ?? null,
          },
        });
      }),
    );

    this.logger.log(
      `Se vincularon ${vinculadas.size} venta(s) a vehículos registrados después del despacho`,
    );

    return ventas.map((venta) => {
      const vehiculo = vinculadas.get(venta.id);
      if (!vehiculo) return venta;
      const { driver, ...vehicle } = vehiculo;
      return {
        ...venta,
        vehicleId: vehiculo.id,
        plate: vehiculo.plate,
        driverName: driver?.name ?? null,
        vehicle,
      };
    });
  }

  async findOne(id: number) {
    const venta = await this.prisma.ventaCantera.findUnique({
      where: { id },
      include: VENTA_INCLUDE,
    });
    if (!venta) throw new NotFoundException('LA VENTA NO EXISTE');
    return venta;
  }

  /** Historial del supervisor en la app. */
  findByUser(userId: number) {
    return this.prisma.ventaCantera.findMany({
      where: { userId, isActive: true },
      include: VENTA_INCLUDE,
      orderBy: { capturedAt: 'desc' },
      take: 100,
    });
  }

  /**
   * Corregir una venta puede mover el saldo de stock (m³ y/o material) y, si
   * cambia el material o la línea de orden, a qué pedido se descuenta el
   * despacho — si no, el stock y las órdenes seguirían con los datos viejos y
   * nadie lo notaría hasta el inventario o hasta que el cliente reclame que su
   * orden "no tiene nada despachado" pese a que el despacho ya ocurrió.
   */
  async update(id: number, data: UpdateVentaDto) {
    const existente = await this.findOne(id);

    const { compradorId, materialId, ordenItemId, ...resto } = data;

    if (ordenItemId != null && materialId == null) {
      throw new BusinessException(
        'MATERIAL_REQUERIDO',
        'PARA VINCULAR LA VENTA A UNA ORDEN HAY QUE INDICAR EL MATERIAL',
        false,
      );
    }
    // Si esta venta ya pertenecía a una orden y se le cambia el material sin
    // decir qué pasa con esa línea, la venta quedaría apuntando a un
    // ordenItemId de OTRO material — justo la inconsistencia que create()
    // nunca permite que exista.
    if (
      materialId != null &&
      materialId !== existente.materialId &&
      ordenItemId === undefined &&
      existente.ordenItemId != null
    ) {
      throw new BusinessException(
        'ORDEN_ITEM_REQUERIDO',
        'ESTA VENTA ESTÁ VINCULADA A UNA ORDEN: INDIQUE LA NUEVA LÍNEA O QUITE LA VINCULACIÓN',
        false,
      );
    }

    // Cambiar el comprador rehace también su copia: si se guardara solo el id,
    // la grilla seguiría mostrando el nombre del cliente anterior.
    const comprador =
      compradorId != null ? await this.resolverComprador(compradorId) : null;

    let avisoBajoStockOrdenItemId: number | undefined;

    const actualizada = await this.prisma.$transaction(async (tx) => {
      let nuevoOrdenId = existente.ordenId;
      let nuevoOrdenItemId = existente.ordenItemId;
      const nuevoMaterialId = materialId ?? existente.materialId;

      // ordenItemId viene SIEMPRE que el material cambió (ya validado arriba):
      // o apunta a la nueva línea, o viene null para dejar la venta libre.
      if (ordenItemId !== undefined) {
        if (ordenItemId) {
          const resuelto = await this.ordenes.resolverOrdenItem(
            tx,
            ordenItemId,
            Number(data.m3 ?? existente.m3),
          );
          if (resuelto.materialId !== nuevoMaterialId) {
            throw new BusinessException(
              'MATERIAL_ORDEN_ITEM_NO_COINCIDE',
              'LA LÍNEA DE ORDEN ELEGIDA NO ES DE ESE MATERIAL',
              false,
            );
          }
          nuevoOrdenId = resuelto.ordenId;
          nuevoOrdenItemId = ordenItemId;
          avisoBajoStockOrdenItemId = resuelto.avisoBajoStockOrdenItemId;
        } else {
          nuevoOrdenId = null;
          nuevoOrdenItemId = null;
        }
      }

      const venta = await tx.ventaCantera.update({
        where: { id },
        data: {
          ...resto,
          ...(materialId != null && { materialId: nuevoMaterialId }),
          ...(ordenItemId !== undefined && {
            ordenId: nuevoOrdenId,
            ordenItemId: nuevoOrdenItemId,
          }),
          ...(comprador && {
            compradorId: comprador.id,
            comprador: comprador.companyname,
          }),
        },
        include: VENTA_INCLUDE,
      });

      const afectaSaldo = data.m3 != null || materialId != null;

      if (afectaSaldo) {
        await this.stock.ajustarSalida(tx, id, {
          m3: Number(data.m3 ?? existente.m3),
          canteraId: existente.canteraId,
          materialId: nuevoMaterialId,
        });
      }

      // Solo si algo que mueve el saldo cambió: editar nada más la observación
      // o el comprador no tiene por qué recalcular ninguna orden. Recalcula la
      // orden VIEJA (por si esta venta ya no cuenta ahí) y la NUEVA (si entró
      // a otra) — o la de siempre si solo cambiaron los m³.
      if (afectaSaldo) {
        if (existente.ordenId != null) {
          await this.ordenes.recalcularEstadoOrden(tx, existente.ordenId);
        }
        if (nuevoOrdenId != null && nuevoOrdenId !== existente.ordenId) {
          await this.ordenes.recalcularEstadoOrden(tx, nuevoOrdenId);
        }
      }

      return venta;
    });

    // Sin await: la corrección ya quedó guardada, el aviso no debe demorarla.
    if (avisoBajoStockOrdenItemId != null) {
      void this.ordenes.avisarBajoStockSiCorresponde(avisoBajoStockOrdenItemId);
    }

    return actualizada;
  }

  /**
   * Eliminación lógica, igual que en el resto del sistema: la fila queda para el
   * histórico y desaparece de la grilla. El material vuelve al saldo — si la
   * venta no ocurrió, esos m³ siguen en la cantera.
   */
  async remove(id: number) {
    await this.findOne(id);

    return this.prisma.$transaction(async (tx) => {
      const anulada = await tx.ventaCantera.update({
        where: { id },
        data: { isActive: false },
      });

      await this.stock.revertirSalida(tx, id);

      if (anulada.ordenId != null) {
        await this.ordenes.recalcularEstadoOrden(tx, anulada.ordenId);
      }

      return anulada;
    });
  }

  /**
   * Datos que la app necesita al teclear el ID del vehículo: placa y chofer del
   * momento. Ambos se guardan como copia en la venta porque el chofer de un
   * vehículo cambia y el histórico debe conservar quién manejaba ese día.
   */
  async findVehiculo(vehicleid: string) {
    const vehicle = await this.prisma.vehicle.findFirst({
      where: {
        vehicleid: { equals: (vehicleid ?? '').trim(), mode: 'insensitive' },
        isActive: true,
      },
      select: {
        id: true,
        vehicleid: true,
        plate: true,
        brand: true,
        model: true,
        type: true,
        capacity: true,
        driver: { select: { id: true, name: true } },
      },
    });

    if (!vehicle) throw new NotFoundException('EL VEHÍCULO NO EXISTE');
    return vehicle;
  }

  /**
   * Consumo de ventas, agrupado por cantera, material, vehículo, comprador,
   * orden y tipo de cliente. Las agrupaciones son siempre sumas de lo
   * despachado en el rango filtrado; el bloque `stock` es aparte, y es el
   * único que muestra un saldo (el de cantera, siempre el actual).
   */
  async reporteConsumo(query: QueryVentasDto) {
    const ventas = await this.findAll(query);

    const totalM3 = ventas.reduce((acc, v) => acc + (v.m3 ?? 0), 0);

    const agrupar = <K extends string | number>(
      clave: (v: (typeof ventas)[number]) => K | null,
      etiqueta: (v: (typeof ventas)[number]) => string,
    ) => {
      const mapa = new Map<
        K,
        { etiqueta: string; m3: number; viajes: number }
      >();
      for (const venta of ventas) {
        const k = clave(venta);
        if (k == null) continue;
        const actual = mapa.get(k) ?? {
          etiqueta: etiqueta(venta),
          m3: 0,
          viajes: 0,
        };
        actual.m3 += venta.m3 ?? 0;
        actual.viajes += 1;
        mapa.set(k, actual);
      }
      return [...mapa.entries()]
        .map(([id, valor]) => ({ id, ...valor }))
        .sort((a, b) => b.m3 - a.m3);
    };

    return {
      totales: { viajes: ventas.length, m3: totalM3 },
      porCantera: agrupar(
        (v) => v.canteraId,
        (v) => v.cantera?.nombre ?? '—',
      ),
      porMaterial: agrupar(
        (v) => v.materialId,
        (v) => v.material?.materialType ?? '—',
      ),
      // Se agrupa por el texto tecleado, no por vehicleId: así los despachos de
      // un vehículo que no está en el catálogo también quedan contabilizados.
      porVehiculo: agrupar(
        (v) => v.vehicleIdText,
        (v) => v.plate ?? v.vehicleIdText,
      ),
      // Cuánto le vendimos a cada cliente. Es lo que el comprador como texto
      // libre no permitía calcular: el mismo cliente escrito de tres formas
      // aparecía como tres compradores distintos.
      porComprador: agrupar(
        (v) => v.compradorId,
        (v) => v.compradorCliente?.companyname ?? v.comprador ?? '—',
      ),
      // Cuánto se despachó por cada pedido. Las ventas sin orden (todavía la
      // mayoría, hasta que la app la mande siempre) quedan fuera del grupo,
      // igual que quedan fuera de porMaterial las que no tienen material.
      porOrden: agrupar(
        (v) => v.ordenId,
        (v) => v.orden?.codigo ?? '—',
      ),
      // Interna (PRIVADO, obra propia) vs Externa (PUBLICO, cliente de
      // afuera). Mismo ClientType que ya distingue esto en todo el sistema.
      porTipoCliente: agrupar(
        (v) => v.compradorCliente?.type ?? null,
        (v) => (v.compradorCliente?.type === 'PRIVADO' ? 'Interna' : 'Externa'),
      ),
      // El saldo es siempre el actual, no el del rango de fechas filtrado: un
      // "disponible" de hace tres meses no le sirve a nadie para decidir hoy.
      stock: await this.stock.getStockGeneral(query.canteraId),
      movimientos: ventas,
    };
  }
}
