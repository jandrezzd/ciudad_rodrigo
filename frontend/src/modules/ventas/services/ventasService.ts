import axiosInstance from '@/config/axios';
import {
  CatalogoComprador,
  CrearVentaWebData,
  IngresoStockData,
  UpdateVentaData,
  VentaCantera,
  VentaConsumoReport,
  VentaFilters,
  VentaQr,
  VentaStock,
  VentaStockCantera,
  VentaStockMovimiento,
  VentaStockReport,
  VehiculoVentaRapido,
} from '../types';

/** El backend a veces envuelve en { data }; mismo desempaquetado defensivo que
 *  usa transportLogService. */
const unwrap = <T,>(payload: unknown): T => {
  if (payload && typeof payload === 'object' && 'data' in payload) {
    return (payload as { data: T }).data;
  }
  return payload as T;
};

const unwrapList = <T,>(payload: unknown): T[] => {
  const data = unwrap<T[]>(payload);
  return Array.isArray(data) ? data : [];
};

export const ventasService = {
  getAll: async (filters: VentaFilters = {}): Promise<VentaCantera[]> => {
    const response = await axiosInstance.get('ventas', { params: filters });
    return unwrapList<VentaCantera>(response.data);
  },

  getById: async (id: number): Promise<VentaCantera> => {
    const response = await axiosInstance.get(`ventas/${id}`);
    return unwrap<VentaCantera>(response.data);
  },

  /**
   * Venta registrada a mano desde la web (vehículo que salió sin registrarse
   * en la app). Va como multipart por las fotos opcionales.
   */
  createWeb: async (data: CrearVentaWebData): Promise<VentaCantera> => {
    const form = new FormData();
    form.append('uuid', data.uuid);
    form.append('capturedAt', data.capturedAt);
    form.append('qrcode', data.qrcode);
    form.append('vehicleIdText', data.vehicleIdText);
    form.append('m3', String(data.m3));
    form.append('ordenItemId', String(data.ordenItemId));
    if (data.transportistaId) {
      form.append('transportistaId', String(data.transportistaId));
    }
    form.append('observation', data.observation);
    for (const [campo, archivo] of Object.entries(data.fotos ?? {})) {
      if (archivo) form.append(campo, archivo);
    }
    const response = await axiosInstance.post('ventas/web', form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    return unwrap<VentaCantera>(response.data);
  },

  /**
   * Vehículo nuevo desde "Registrar venta": solo placa y cubicaje. Si la placa
   * ya existe devuelve ese vehículo; si no, lo crea EXTERNO sin proveedor.
   */
  registrarVehiculo: async (data: {
    plate: string;
    capacity: number;
  }): Promise<VehiculoVentaRapido> => {
    const response = await axiosInstance.post('ventas/vehiculo', data);
    return unwrap<VehiculoVentaRapido>(response.data);
  },

  update: async (id: number, data: UpdateVentaData): Promise<VentaCantera> => {
    const response = await axiosInstance.patch(`ventas/${id}`, data);
    return unwrap<VentaCantera>(response.data);
  },

  /** Eliminación lógica: la fila queda en la base y desaparece de la grilla. */
  remove: async (id: number): Promise<void> => {
    await axiosInstance.delete(`ventas/${id}`);
  },

  getQrs: async (): Promise<VentaQr[]> => {
    const response = await axiosInstance.get('ventas/qr');
    return unwrapList<VentaQr>(response.data);
  },

  /**
   * Genera (o regenera) el QR de las canteras indicadas. Devuelve las rutas de
   * los PNG: el ZIP lo arma el navegador, igual que con los QR de vehículo.
   */
  generateQr: async (
    canteraIds: number[]
  ): Promise<{ success: boolean; qrUrls: string[] }> => {
    const response = await axiosInstance.post('ventas/qr/generate', { canteraIds });
    return response.data;
  },

  /** Baja lógica del punto de venta. Las ventas ya registradas se conservan. */
  deactivateQr: async (canteraId: number): Promise<void> => {
    await axiosInstance.patch(`ventas/qr/${canteraId}/deactivate`);
  },

  /** Catálogo cliente→obra→orden→materiales (órdenes abiertas). Se usa para el
   *  selector de Material del modal "Editar venta", filtrado por comprador. */
  getOrdenesAbiertas: async (): Promise<CatalogoComprador[]> => {
    const response = await axiosInstance.get('ventas/ordenes/abiertas');
    return unwrapList<CatalogoComprador>(response.data);
  },

  getReporteConsumo: async (filters: VentaFilters = {}): Promise<VentaConsumoReport> => {
    const response = await axiosInstance.get('ventas/reportes/consumo', {
      params: filters,
    });
    return unwrap<VentaConsumoReport>(response.data);
  },

  // ─── Stock ──────────────────────────────────────────────────────────────────

  /** Stock de todos los puntos de venta, o de uno solo. */
  getStock: async (canteraId?: number): Promise<VentaStockReport> => {
    const response = await axiosInstance.get('ventas/stock', {
      params: canteraId ? { canteraId } : undefined,
    });
    return unwrap<VentaStockReport>(response.data);
  },

  getStockCantera: async (canteraId: number): Promise<VentaStockCantera> => {
    const response = await axiosInstance.get(`ventas/stock/cantera/${canteraId}`);
    return unwrap<VentaStockCantera>(response.data);
  },

  /** Libro mayor: ingresos, ventas, ajustes y reversas de una cantera. */
  getMovimientosStock: async (canteraId: number): Promise<VentaStockMovimiento[]> => {
    const response = await axiosInstance.get(
      `ventas/stock/cantera/${canteraId}/movimientos`
    );
    return unwrapList<VentaStockMovimiento>(response.data);
  },

  /** Llega material a la cantera: suma a lo asignado. */
  registrarIngreso: async (data: IngresoStockData): Promise<VentaStock> => {
    const response = await axiosInstance.post('ventas/stock/ingreso', data);
    return unwrap<VentaStock>(response.data);
  },

  /** Corrección manual del asignado. El motivo es obligatorio. */
  ajustarStock: async (
    stockId: number,
    m3Asignados: number,
    motivo: string
  ): Promise<VentaStock> => {
    const response = await axiosInstance.patch(`ventas/stock/${stockId}`, {
      m3Asignados,
      motivo,
    });
    return unwrap<VentaStock>(response.data);
  },

  /** Retira el material del punto de venta. Baja lógica: el histórico se conserva. */
  retirarStock: async (stockId: number): Promise<void> => {
    await axiosInstance.delete(`ventas/stock/${stockId}`);
  },

  /** Borra un movimiento manual y deshace su efecto sobre el asignado. */
  eliminarMovimientoStock: async (movimientoId: number): Promise<void> => {
    await axiosInstance.delete(`ventas/stock/movimientos/${movimientoId}`);
  },
};
