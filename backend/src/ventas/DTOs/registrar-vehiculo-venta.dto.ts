import { Type } from 'class-transformer';
import { IsNumber, IsString, Min, MinLength } from 'class-validator';

/**
 * Vehículo nuevo desde "Registrar venta": solo placa y cubicaje. No pide
 * proveedor ni empresa — el camión ya salió y la venta no debe esperar por
 * eso; esos datos se completan después en Vehículos.
 */
export class RegistrarVehiculoVentaDto {
  @IsString()
  @MinLength(6, { message: 'PLACA INVÁLIDA' })
  plate: string;

  @Type(() => Number)
  @IsNumber({}, { message: 'EL CUBICAJE DEBE SER UN NÚMERO' })
  @Min(0.001, { message: 'EL CUBICAJE DEBE SER MAYOR A CERO' })
  capacity: number;
}
