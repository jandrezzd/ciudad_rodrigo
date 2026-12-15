import type { EmpresaVendedora } from '@/modules/ventas-ordenes/types';
/**
 * Venta de cantera: despacho de material vendido.
 *
 * No es una variante de TransportLog. No tiene llegada, ni emparejamiento, ni
 * desviación de m³, ni planificación. Sí descuenta stock, pero del suyo propio
 * (VentaCanteraStock), no del saldo asignado por planificación al flujo
 * cantera->obra. Por eso el módulo es independiente.
 */
export interface VentaCantera {
  id: number;
  /** Código correlativo del viaje de venta, ej. VEN-00001-2026. */
  codigo?: string | null;
  uuid: string;
  userId: number;
  canteraId: number;
  qrcode: string;

  /** Lo que tecleó el supervisor. Siempre presente. */
  vehicleIdText: string;
  /** Null cuando no se pudo resolver contra el catálogo: el registro se guarda
   *  igual (el camión ya salió) y queda marcado para completar desde acá. */
  vehicleId: number | null;

  /** Foto del momento del despacho: el vehículo puede cambiar de chofer. */
  plate: string | null;
  driverName: string | null;

  materialId: number;
  m3: number;

  /** Obra y orden contra las que se descontó, si la venta vino de la cascada
   *  cliente→obra→orden→material. Null en despachos previos a ese cambio. */
  constSiteId: number | null;
  ordenId: number | null;
  ordenItemId: number | null;
  constSite?: { id: number; name: string | null } | null;
  orden?: {
    id: number;
    codigo: string;
    /** Empresa nuestra que vendió, tomada de la orden. Null en órdenes antiguas. */
    empresaVendedora?: EmpresaVendedora | null;
    transportista?: { id: number; name: string } | null;
  } | null;
  /** Transportista que llevó la carga (elegido en la app). */
  transportistaId?: number | null;
  transportista?: { id: number; name: string } | null;

  /** Cliente al que se le vendió. */
  compradorId: number | null;
  /** Nombre comercial del cliente al momento del despacho: es una copia, no la
   *  relación viva, así que no cambia si después renombran al cliente. */
  comprador: string | null;
  compradorCliente?: {
    id: number;
    name: string;
    companyname: string;
    ruc: string | null;
  } | null;

  observation: string | null;

  lat: number | null;
  lng: number | null;

  /** Hora real del despacho, no la de sincronización. */
  capturedAt: string;
  createdAt: string;
  updatedAt?: string;
  isActive: boolean;

  /** APP = desde el teléfono; WEB = registrada a mano en Ventas del material. */
  origen?: VentaOrigen;

  platePath: string | null;
  materialPath: string | null;
  driverPath: string | null;
  vehiclePath: string | null;

  cantera?: {
    id: number;
    nombre: string | null;
    materialProvider?: { id: number; razonsocial: string | null } | null;
  } | null;

  vehicle?: {
    id: number;
    vehicleid: string;
    plate: string;
    brand?: string | null;
    model?: string | null;
    /** INTERNO | EXTERNO. Viene del join, no se guarda en la venta. */
    type?: string | null;
    company?: string | null;
    capacity?: number | null;
  } | null;

  material?: { id: number; materialType: string } | null;
  user?: { id: number; name: string } | null;
}

export type VentaOrigen = 'APP' | 'WEB';

/** Fotos opcionales de una venta registrada desde la web (mismos campos que la app). */
export type FotoVentaCampo = 'plate' | 'material' | 'driver' | 'vehicle';

/**
 * Venta registrada a mano desde la web. El comprador no viaja: el servidor lo
 * toma de la orden. La observación es el motivo del registro manual.
 */
export interface CrearVentaWebData {
  uuid: string;
  /** ISO 8601: fecha y hora real del despacho. */
  capturedAt: string;
  /** Código del QR de venta de la cantera (VC-003). */
  qrcode: string;
  /** Placa del vehículo. */
  vehicleIdText: string;
  m3: number;
  ordenItemId: number;
  transportistaId?: number;
  observation: string;
  fotos?: Partial<Record<FotoVentaCampo, File>>;
}

/** Vehículo devuelto al crearlo (o encontrarlo) desde "Registrar venta". */
export interface VehiculoVentaRapido {
  id: number;
  vehicleid: string;
  plate: string;
  capacity: number;
  type: 'INTERNO' | 'EXTERNO';
}

/** QR de venta de una cantera. Su existencia es lo que la marca como punto de venta. */
export interface VentaQr {
  id: number;
  canteraId: number;
  qrcode: string;
  url: string;
  isActive: boolean;
  cantera?: {
    id: number;
    nombre: string | null;
    provincia?: string | null;
    canton?: string | null;
    materialProvider?: { id: number; razonsocial: string | null } | null;
  } | null;
}

export interface VentaFilters {
  canteraId?: number;
  vehicleId?: number;
  materialId?: number;
  ordenId?: number;
  /** Cliente comprador (Client.id). */
  compradorId?: number;
  /** Ambas se comparan contra capturedAt. */
  desde?: string;
  hasta?: string;
}

export interface UpdateVentaData {
  m3?: number;
  /** Se manda el id: el servidor rehace la copia del nombre. */
  compradorId?: number;
  /** Si se manda, tiene que venir junto con `ordenItemId` (una línea de una
   *  orden abierta de ese comprador, o `null` para dejar la venta libre). */
  materialId?: number;
  /** `null` desvincula la venta de cualquier orden; `undefined` no toca el
   *  vínculo que ya tenía. */
  ordenItemId?: number | null;
  observation?: string | null;
}

// ─── Catálogo comprador → obra → orden → materiales ────────────────────────
// Mismo shape que devuelve GET ventas/ordenes/abiertas (el que ya consume la
// app móvil), reutilizado acá para el selector de Material de "Editar venta".

export interface CatalogoOrdenItem {
  ordenItemId: number;
  materialId: number;
  materialType: string;
  asignadoM3: number;
  despachadoM3: number;
  disponibleM3: number;
}

export interface CatalogoOrden {
  ordenId: number;
  codigo: string;
  /** Transportista de la orden, si tiene. */
  transportista?: { id: number; name: string } | null;
  items: CatalogoOrdenItem[];
}

export interface CatalogoObra {
  constSiteId: number;
  constSiteNombre: string;
  ordenes: CatalogoOrden[];
}

export interface CatalogoComprador {
  clientId: number;
  clientNombre: string;
  clientTipo: string;
  obras: CatalogoObra[];
}

export interface VentaConsumoGrupo {
  id: number | string;
  etiqueta: string;
  m3: number;
  viajes: number;
}

/** Los m³ de un material que una cantera tiene para vender. */
export interface VentaStock {
  id: number;
  canteraId: number;
  materialId: number;
  m3Asignados: number;
  isActive: boolean;
  material?: { id: number; materialType: string } | null;

  /** Calculados por el backend, solo lectura. */
  asignadoM3: number;
  consumidoM3: number;
  disponibleM3: number;
  /** Se vendió más de lo asignado. Con la app offline la venta ya ocurrió: se
   *  registra y se marca, no se rechaza. */
  excedido: boolean;
}

export interface VentaStockCantera {
  id: number;
  nombre: string | null;
  provincia?: string | null;
  canton?: string | null;
  materialProvider?: {
    id: number;
    razonsocial: string | null;
    nombreComercial?: string | null;
  } | null;
  materiales: VentaStock[];
}

export interface VentaStockReport {
  canteras: VentaStockCantera[];
  totales: { asignadoM3: number; consumidoM3: number; disponibleM3: number };
}

export type VentaStockTipo = 'INGRESO' | 'SALIDA' | 'AJUSTE' | 'REVERSA';

export interface VentaStockMovimiento {
  id: number;
  stockId: number;
  ventaId: number | null;
  m3: number;
  tipo: VentaStockTipo;
  motivo: string | null;
  capturedAt: string;
  createdAt: string;
  stock?: {
    id: number;
    material?: { id: number; materialType: string } | null;
  } | null;
  user?: { id: number; name: string } | null;
  venta?: {
    id: number;
    codigo?: string | null;
    vehicleIdText: string;
    plate: string | null;
    comprador: string | null;
    orden?: { id: number; codigo: string } | null;
  } | null;
}

export interface IngresoStockData {
  canteraId: number;
  materialId: number;
  m3: number;
  motivo?: string;
}

export interface VentaConsumoReport {
  totales: { viajes: number; m3: number };
  porCantera: VentaConsumoGrupo[];
  porMaterial: VentaConsumoGrupo[];
  porVehiculo: VentaConsumoGrupo[];
  /** Cuánto se le vendió a cada cliente. */
  porComprador: VentaConsumoGrupo[];
  /** Cuánto se despachó contra cada orden de venta. Las ventas sin orden quedan
   *  fuera del grupo, igual que las sin material quedan fuera de porMaterial. */
  porOrden: VentaConsumoGrupo[];
  /** Interna (PRIVADO) vs Externa (PUBLICO), según el tipo del cliente comprador. */
  porTipoCliente: VentaConsumoGrupo[];
  /** Saldo actual, no el del rango filtrado: un "disponible" de hace tres meses
   *  no sirve para decidir hoy. */
  stock: VentaStockReport;
  movimientos: VentaCantera[];
}
