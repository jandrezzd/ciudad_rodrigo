import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsNumberString,
  IsUUID,
  IsISO8601,
  MinLength,
  MaxLength,
} from 'class-validator';

/**
 * Venta registrada a mano desde la web (Ventas del material → Registrar venta),
 * para los vehículos que salieron sin que nadie los registrara en la app.
 *
 * Mismos datos que envía la app, con tres diferencias:
 * - la orden es obligatoria (de ella salen cliente, obra y material);
 * - el comprador no viaja: el servidor lo toma de la orden;
 * - la observación es obligatoria: es el motivo del registro manual.
 *
 * Llega como multipart (fotos opcionales), así que los números son strings.
 */
export class CreateVentaWebDto {
  /** Lo genera la web al abrir el formulario: un doble clic no duplica la venta. */
  @IsUUID('4')
  uuid: string;

  /** Fecha y hora real del despacho (no la del registro). */
  @IsISO8601({}, { message: 'INDIQUE LA FECHA Y HORA DEL DESPACHO' })
  capturedAt: string;

  /** Código del QR de venta de la cantera elegida (VC-003). */
  @IsString()
  @IsNotEmpty({ message: 'SELECCIONE LA CANTERA' })
  qrcode: string;

  /** Placa del vehículo. */
  @IsString()
  @IsNotEmpty({ message: 'INDIQUE LA PLACA DEL VEHÍCULO' })
  vehicleIdText: string;

  @IsNumberString({}, { message: 'LOS M³ DEBEN SER UN NÚMERO' })
  m3: string;

  @IsNumberString({}, { message: 'SELECCIONE LA ORDEN Y EL MATERIAL' })
  ordenItemId: string;

  @IsOptional()
  @IsNumberString()
  transportistaId?: string;

  @IsString()
  @MinLength(3, { message: 'INDIQUE EL MOTIVO DEL REGISTRO MANUAL' })
  @MaxLength(500)
  observation: string;
}
