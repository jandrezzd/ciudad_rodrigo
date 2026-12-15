import { IsString, IsOptional, IsEnum } from 'class-validator';
import { ClientType } from '@prisma/client';

export class CreateClientDto {
  @IsOptional()
  @IsString()
  name?: string;

  /** RUC y/o cédula: al menos uno (lo valida el servicio). Público = RUC obligatorio. */
  @IsOptional()
  @IsString()
  ruc?: string;

  @IsOptional()
  @IsString()
  cedula?: string;

  @IsString()
  companyname: string;

  @IsOptional()
  @IsString()
  province?: string;

  @IsOptional()
  @IsString()
  canton?: string;

  @IsOptional()
  @IsString()
  address?: string;

  /** Obligatorio. En pantalla: PRIVADO = Interno, PUBLICO = Externo. */
  @IsEnum(ClientType, {
    message: 'SELECCIONE EL TIPO DE CLIENTE: INTERNO O EXTERNO',
  })
  type: ClientType;

  @IsOptional()
  @IsString()
  email?: string;

  @IsOptional()
  @IsString()
  phone?: string;
}
