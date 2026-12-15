import { VentasService } from './ventas.service';
import { BusinessException } from '../common/business.exception';

/**
 * Reglas del alta de ventas.
 *
 * Se instancia el servicio a mano con un Prisma mockeado: no necesita el
 * contenedor de DI para probar esto, y así el test corre sin base de datos
 * (mismo criterio que transport-log.service.spec.ts).
 */

const UUID = '11111111-2222-4333-8444-555555555555';

const datosVenta = (extra: Record<string, any> = {}) => ({
  uuid: UUID,
  capturedAt: new Date().toISOString(),
  qrcode: 'VC-002',
  vehicleIdText: 'VI-003',
  materialId: '5',
  m3: '12.5',
  compradorId: '4',
  observation: null,
  lat: '-2.1894',
  lng: '-79.889',
  ...extra,
});

const crearPrisma = (overrides: Record<string, any> = {}) => {
  const prisma: any = crearTablas(overrides);
  // El alta escribe la venta y su movimiento de stock en la misma transacción.
  // El mock ejecuta el callback con el propio prisma: para estas pruebas el
  // cliente transaccional y el normal son el mismo objeto.
  // La vinculación de vehículos pendientes usa la forma de arreglo.
  prisma.$transaction = jest.fn(async (cb: any) =>
    Array.isArray(cb) ? Promise.all(cb) : cb(prisma),
  );
  return prisma;
};

/**
 * Doble del stock. Lo que se prueba aquí son las reglas del alta de ventas; el
 * descuento tiene sus propias reglas y su propio servicio.
 */
const crearStock = () => ({
  registrarSalida: jest.fn().mockResolvedValue(null),
  ajustarSalida: jest.fn().mockResolvedValue(null),
  revertirSalida: jest.fn().mockResolvedValue(null),
  getStockGeneral: jest.fn().mockResolvedValue({
    canteras: [],
    totales: { asignadoM3: 0, consumidoM3: 0, disponibleM3: 0 },
  }),
});

const crearTablas = (overrides: Record<string, any> = {}) => ({
  ventaCantera: {
    findUnique: jest.fn().mockResolvedValue(null),
    upsert: jest.fn().mockImplementation(async ({ create }: any) => ({
      id: 1,
      ...create,
    })),
    findMany: jest.fn().mockResolvedValue([]),
    update: jest.fn().mockResolvedValue({ id: 1, isActive: false }),
    updateMany: jest.fn().mockResolvedValue({ count: 0 }),
  },
  canteraVentaQr: {
    findUnique: jest.fn().mockResolvedValue({ canteraId: 2, isActive: true }),
  },
  ventaCanteraSequence: {
    upsert: jest.fn().mockResolvedValue({ year: 2026, last: 12 }),
  },
  material: { findUnique: jest.fn().mockResolvedValue({ id: 5 }) },
  client: {
    findUnique: jest.fn().mockResolvedValue({
      id: 4,
      companyname: 'CONSTRUCTORA XYZ S.A.',
      isActive: true,
    }),
  },
  vehicle: {
    findFirst: jest.fn().mockResolvedValue({
      id: 7,
      plate: 'MMM0000',
      driver: { name: 'Juan Pérez' },
    }),
    findMany: jest.fn().mockResolvedValue([]),
  },
  ventaOrden: {
    findUnique: jest.fn().mockResolvedValue({ transportistaId: null }),
  },
  transportista: {
    findUnique: jest.fn(({ where }: any) => Promise.resolve({ id: where.id })),
  },
  ...overrides,
});

/**
 * Doble de las órdenes. Igual que el stock: lo que se prueba aquí son las
 * reglas del alta de ventas, no las de la orden — esas tienen su propio spec.
 */
const crearOrdenes = () => ({
  resolverOrdenItem: jest.fn(),
  recalcularEstadoOrden: jest.fn().mockResolvedValue(undefined),
});

const crearServicio = (
  prisma: any,
  stock: any = crearStock(),
  ordenes: any = crearOrdenes(),
) => new VentasService(prisma, stock, ordenes);

describe('VentasService.create', () => {
  it('asigna a la venta nueva el siguiente código correlativo', async () => {
    const prisma = crearPrisma();
    const venta = await crearServicio(prisma).create(
      3,
      datosVenta({ capturedAt: '2026-09-30T13:20:00.000Z' }) as any,
      {},
    );

    expect(venta.codigo).toBe('VEN-00012-2026');
    expect(prisma.ventaCanteraSequence.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { year: 2026 } }),
    );
  });

  // Un reenvío de la app (mismo uuid) no debe gastar un número del correlativo.
  it('no genera código si la venta ya existe (reenvío idempotente)', async () => {
    const prisma = crearPrisma();
    prisma.ventaCantera.findUnique.mockResolvedValue({ id: 1 });

    await crearServicio(prisma).create(3, datosVenta() as any, {});

    expect(prisma.ventaCanteraSequence.upsert).not.toHaveBeenCalled();
  });

  it('registra la venta resolviendo el vehículo y guardando placa y chofer como copia', async () => {
    const prisma = crearPrisma();
    const venta = await crearServicio(prisma).create(
      3,
      datosVenta() as any,
      {},
    );

    expect(prisma.ventaCantera.upsert).toHaveBeenCalledTimes(1);
    expect(venta.vehicleId).toBe(7);
    expect(venta.plate).toBe('MMM0000');
    expect(venta.driverName).toBe('Juan Pérez');
  });

  it('guarda el comprador como cliente y copia su nombre comercial', async () => {
    // El nombre lo escribe el servidor desde el cliente: la app solo manda el id,
    // así que no hay forma de que quede guardado un nombre que no corresponda.
    const prisma = crearPrisma();
    const venta = await crearServicio(prisma).create(
      3,
      datosVenta() as any,
      {},
    );

    expect(venta.compradorId).toBe(4);
    expect(venta.comprador).toBe('CONSTRUCTORA XYZ S.A.');
  });

  it('ignora el nombre de comprador que pueda mandar la app', async () => {
    const prisma = crearPrisma();
    const venta = await crearServicio(prisma).create(
      3,
      datosVenta({ comprador: 'NOMBRE INVENTADO' }) as any,
      {},
    );

    expect(venta.comprador).toBe('CONSTRUCTORA XYZ S.A.');
  });

  it('rechaza sin reintento un comprador inexistente', async () => {
    const prisma = crearPrisma();
    prisma.client.findUnique.mockResolvedValue(null);

    await expect(
      crearServicio(prisma).create(3, datosVenta() as any, {}),
    ).rejects.toMatchObject({ code: 'COMPRADOR_NOT_FOUND', retryable: false });
  });

  it('rechaza sin reintento un cliente dado de baja', async () => {
    const prisma = crearPrisma();
    prisma.client.findUnique.mockResolvedValue({
      id: 4,
      companyname: 'CONSTRUCTORA XYZ S.A.',
      isActive: false,
    });

    await expect(
      crearServicio(prisma).create(3, datosVenta() as any, {}),
    ).rejects.toMatchObject({ code: 'COMPRADOR_INACTIVO', retryable: false });
  });

  it('rechaza una venta sin comprador', async () => {
    const prisma = crearPrisma();

    await expect(
      crearServicio(prisma).create(
        3,
        datosVenta({ compradorId: '0' }) as any,
        {},
      ),
    ).rejects.toMatchObject({ code: 'COMPRADOR_REQUERIDO', retryable: false });
  });

  it('guarda la cantera del QR y los m3 enviados', async () => {
    const prisma = crearPrisma();
    const venta = await crearServicio(prisma).create(
      3,
      datosVenta() as any,
      {},
    );

    expect(venta.canteraId).toBe(2);
    expect(venta.m3).toBe(12.5);
  });

  it('normaliza el qrcode a mayúsculas antes de buscarlo', async () => {
    const prisma = crearPrisma();
    await crearServicio(prisma).create(
      3,
      datosVenta({ qrcode: 'vc-002' }) as any,
      {},
    );

    expect(prisma.canteraVentaQr.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { qrcode: 'VC-002' } }),
    );
  });

  it('es idempotente: un reenvío del mismo uuid devuelve la venta ya registrada sin volver a escribir', async () => {
    const prisma = crearPrisma();
    prisma.ventaCantera.findUnique.mockResolvedValue({ id: 42, uuid: UUID });

    const venta = await crearServicio(prisma).create(
      3,
      datosVenta() as any,
      {},
    );

    expect(venta.id).toBe(42);
    expect(prisma.ventaCantera.upsert).not.toHaveBeenCalled();
  });

  it('registra la venta aunque el vehículo no esté en el catálogo: el camión ya salió', async () => {
    const prisma = crearPrisma();
    prisma.vehicle.findFirst.mockResolvedValue(null);

    const venta = await crearServicio(prisma).create(
      3,
      datosVenta({ vehicleIdText: 'NO-EXISTE' }) as any,
      {},
    );

    expect(venta.vehicleId).toBeNull();
    expect(venta.vehicleIdText).toBe('NO-EXISTE');
    expect(venta.plate).toBeNull();
  });

  it('acepta la venta aunque el punto de venta se haya dado de baja después del despacho', async () => {
    // Las ventas se acumulan días en el teléfono. Si en ese lapso alguien
    // desactiva el QR, rechazarlas las dejaría FAILED para siempre y el dato se
    // perdería: la baja vale hacia adelante, no borra lo ya ocurrido.
    const prisma = crearPrisma();
    prisma.canteraVentaQr.findUnique.mockResolvedValue({
      canteraId: 2,
      isActive: false,
    });

    const venta = await crearServicio(prisma).create(
      3,
      datosVenta() as any,
      {},
    );

    expect(venta.canteraId).toBe(2);
    expect(prisma.ventaCantera.upsert).toHaveBeenCalledTimes(1);
  });

  it('rechaza sin reintento un QR que no existe: reenviarlo no lo va a hacer aparecer', async () => {
    const prisma = crearPrisma();
    prisma.canteraVentaQr.findUnique.mockResolvedValue(null);

    await expect(
      crearServicio(prisma).create(3, datosVenta() as any, {}),
    ).rejects.toMatchObject({
      code: 'VENTA_QR_NOT_FOUND',
      retryable: false,
    });
  });

  it('rechaza sin reintento un material inexistente', async () => {
    const prisma = crearPrisma();
    prisma.material.findUnique.mockResolvedValue(null);

    const error = await crearServicio(prisma)
      .create(3, datosVenta() as any, {})
      .catch((e) => e);

    expect(error).toBeInstanceOf(BusinessException);
    expect(error.code).toBe('MATERIAL_NOT_FOUND');
    expect(error.retryable).toBe(false);
  });

  it('guarda las rutas de las cuatro fotos relativas a la carpeta de ventas', async () => {
    const prisma = crearPrisma();
    const cwd = process.cwd();
    const files = {
      plate: [{ path: `${cwd}/uploads/ventas/venta-1.jpg` }],
      material: [{ path: `${cwd}/uploads/ventas/venta-2.jpg` }],
      driver: [{ path: `${cwd}/uploads/ventas/venta-3.jpg` }],
      vehicle: [{ path: `${cwd}/uploads/ventas/venta-4.jpg` }],
    };

    const venta = await crearServicio(prisma).create(
      3,
      datosVenta() as any,
      files,
    );

    expect(venta.platePath).toBe('uploads/ventas/venta-1.jpg');
    expect(venta.materialPath).toBe('uploads/ventas/venta-2.jpg');
    expect(venta.driverPath).toBe('uploads/ventas/venta-3.jpg');
    expect(venta.vehiclePath).toBe('uploads/ventas/venta-4.jpg');
  });

  it('guarda null en las fotos que no se enviaron', async () => {
    const prisma = crearPrisma();
    const venta = await crearServicio(prisma).create(
      3,
      datosVenta() as any,
      {},
    );

    expect(venta.platePath).toBeNull();
    expect(venta.materialPath).toBeNull();
  });

  it('rechaza una venta sin material y sin orden: no hay de dónde derivarlo', async () => {
    const prisma = crearPrisma();
    const payload = datosVenta();
    delete (payload as any).materialId;

    const error = await crearServicio(prisma)
      .create(3, payload as any, {})
      .catch((e) => e);

    expect(error).toBeInstanceOf(BusinessException);
    expect(error.code).toBe('MATERIAL_REQUERIDO');
  });

  it('con ordenItemId, deriva el material de la línea y descuenta la orden en la misma transacción', async () => {
    const prisma = crearPrisma();
    const ordenes = crearOrdenes();
    ordenes.resolverOrdenItem.mockResolvedValue({
      ordenId: 9,
      constSiteId: 20,
      materialId: 55,
    });

    const venta = await crearServicio(prisma, crearStock(), ordenes).create(
      3,
      datosVenta({ ordenItemId: '77' }) as any,
      {},
    );

    // El materialId de la venta es el que devolvió la orden, no el suelto.
    expect(venta.materialId).toBe(55);
    expect(venta.ordenId).toBe(9);
    expect(venta.constSiteId).toBe(20);
    expect(ordenes.resolverOrdenItem).toHaveBeenCalledWith(prisma, 77, 12.5);
    expect(ordenes.recalcularEstadoOrden).toHaveBeenCalledWith(prisma, 9);
  });

  it('si la orden no tiene cupo, no crea la venta ni descuenta ningún stock', async () => {
    const prisma = crearPrisma();
    const ordenes = crearOrdenes();
    ordenes.resolverOrdenItem.mockRejectedValue(
      new BusinessException(
        'ORDEN_SIN_CUPO',
        'LA ORDEN SOLO TIENE 5 M³ DISPONIBLES',
        false,
      ),
    );
    const stock = crearStock();

    await expect(
      crearServicio(prisma, stock, ordenes).create(
        3,
        datosVenta({ ordenItemId: '77' }) as any,
        {},
      ),
    ).rejects.toMatchObject({ code: 'ORDEN_SIN_CUPO' });

    expect(prisma.ventaCantera.upsert).not.toHaveBeenCalled();
    expect(stock.registrarSalida).not.toHaveBeenCalled();
  });

  it('sin ordenItemId no llama a resolverOrdenItem ni a recalcularEstadoOrden: la venta sigue funcionando como hoy', async () => {
    const prisma = crearPrisma();
    const ordenes = crearOrdenes();

    await crearServicio(prisma, crearStock(), ordenes).create(
      3,
      datosVenta() as any,
      {},
    );

    expect(ordenes.resolverOrdenItem).not.toHaveBeenCalled();
    expect(ordenes.recalcularEstadoOrden).not.toHaveBeenCalled();
  });

  describe('transportista', () => {
    const conOrden = () => {
      const ordenes = crearOrdenes();
      ordenes.resolverOrdenItem.mockResolvedValue({
        ordenId: 9,
        constSiteId: 20,
        materialId: 55,
      });
      return ordenes;
    };

    it('guarda el transportista enviado por la app', async () => {
      const prisma = crearPrisma();
      const venta = await crearServicio(prisma, crearStock(), conOrden()).create(
        3,
        datosVenta({ ordenItemId: '77', transportistaId: '6' }) as any,
        {},
      );

      expect(venta.transportistaId).toBe(6);
    });

    it('sin transportista enviado (app vieja) usa el de la orden', async () => {
      const prisma = crearPrisma();
      prisma.ventaOrden.findUnique.mockResolvedValue({ transportistaId: 8 });

      const venta = await crearServicio(prisma, crearStock(), conOrden()).create(
        3,
        datosVenta({ ordenItemId: '77' }) as any,
        {},
      );

      expect(venta.transportistaId).toBe(8);
    });

    it('si el enviado no existe, no rechaza la venta y usa el de la orden', async () => {
      const prisma = crearPrisma();
      prisma.transportista.findUnique.mockResolvedValue(null);
      prisma.ventaOrden.findUnique.mockResolvedValue({ transportistaId: 8 });

      const venta = await crearServicio(prisma, crearStock(), conOrden()).create(
        3,
        datosVenta({ ordenItemId: '77', transportistaId: '99' }) as any,
        {},
      );

      expect(venta.transportistaId).toBe(8);
    });

    it('sin orden ni transportista queda en null', async () => {
      const prisma = crearPrisma();
      const venta = await crearServicio(prisma).create(
        3,
        datosVenta() as any,
        {},
      );

      expect(venta.transportistaId).toBeNull();
    });
  });
});

describe('VentasService.createWeb (registro manual desde la web)', () => {
  const datosWeb = (extra: Record<string, any> = {}) => ({
    uuid: UUID,
    capturedAt: '2026-12-10T15:30:00.000Z',
    qrcode: 'vc-002',
    vehicleIdText: 'abc-1234',
    m3: '8',
    ordenItemId: '21',
    observation: '  Chofer sin la app  ',
    ...extra,
  });

  const preparar = () => {
    const prisma = crearPrisma({
      ventaOrdenItem: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ orden: { clientId: 4 } }),
      },
    });
    const ordenes = crearOrdenes();
    ordenes.resolverOrdenItem.mockResolvedValue({
      ordenId: 30,
      constSiteId: 40,
      materialId: 5,
    });
    const servicio = crearServicio(prisma, crearStock(), ordenes);
    return { prisma, ordenes, servicio };
  };

  it('registra la venta igual que la app, marcada como WEB y con el comprador de la orden', async () => {
    const { prisma, ordenes, servicio } = preparar();

    const venta: any = await servicio.createWeb(3, datosWeb() as any, {});

    expect(ordenes.resolverOrdenItem).toHaveBeenCalledWith(prisma, 21, 8);
    expect(prisma.client.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 4 } }),
    );
    expect(venta).toMatchObject({
      origen: 'WEB',
      userId: 3,
      qrcode: 'VC-002',
      vehicleIdText: 'ABC1234',
      observation: 'Chofer sin la app',
      ordenId: 30,
      compradorId: 4,
      codigo: 'VEN-00012-2026',
    });
  });

  it('la venta de la app queda como APP', async () => {
    const prisma = crearPrisma();
    const venta: any = await crearServicio(prisma).create(
      3,
      datosVenta() as any,
      {},
    );
    expect(venta.origen).toBe('APP');
  });

  it('rechaza una fecha de despacho futura', async () => {
    const { prisma, servicio } = preparar();
    const manana = new Date(Date.now() + 24 * 3600_000).toISOString();

    await expect(
      servicio.createWeb(3, datosWeb({ capturedAt: manana }) as any, {}),
    ).rejects.toMatchObject({ code: 'FECHA_FUTURA' });
    expect(prisma.ventaCantera.upsert).not.toHaveBeenCalled();
  });

  it('rechaza una cantera cuyo QR de venta está dado de baja', async () => {
    const { prisma, servicio } = preparar();
    prisma.canteraVentaQr.findUnique.mockResolvedValue({
      canteraId: 2,
      isActive: false,
    });

    await expect(
      servicio.createWeb(3, datosWeb() as any, {}),
    ).rejects.toMatchObject({ code: 'VENTA_QR_INACTIVO' });
    expect(prisma.ventaCantera.upsert).not.toHaveBeenCalled();
  });

  it('rechaza m³ en cero', async () => {
    const { prisma, servicio } = preparar();

    await expect(
      servicio.createWeb(3, datosWeb({ m3: '0' }) as any, {}),
    ).rejects.toMatchObject({ code: 'M3_INVALIDO' });
    expect(prisma.ventaCantera.upsert).not.toHaveBeenCalled();
  });

  it('rechaza una línea de orden que no existe', async () => {
    const { prisma, servicio } = preparar();
    prisma.ventaOrdenItem.findUnique.mockResolvedValue(null);

    await expect(
      servicio.createWeb(3, datosWeb() as any, {}),
    ).rejects.toMatchObject({ code: 'ORDEN_ITEM_NOT_FOUND' });
  });
});

describe('VentasService.registrarVehiculoRapido (vehículo nuevo en Registrar venta)', () => {
  const preparar = (existente: any = null) => {
    const prisma = crearPrisma({
      vehicle: {
        findUnique: jest.fn().mockResolvedValue(existente),
        create: jest.fn().mockImplementation(async ({ data }: any) => ({
          id: 99,
          ...data,
        })),
      },
      vehicleSequence: {
        findUnique: jest.fn().mockResolvedValue({ prefix: 'TE', last: 41 }),
        update: jest.fn().mockResolvedValue({ prefix: 'TE', last: 42 }),
      },
    });
    return { prisma, servicio: crearServicio(prisma) };
  };

  it('con placa nueva crea un vehículo EXTERNO sin proveedor, con ID automático', async () => {
    const { prisma, servicio } = preparar();

    const vehiculo: any = await servicio.registrarVehiculoRapido({
      plate: 'abc-1234',
      capacity: 14,
    });

    expect(prisma.vehicle.create).toHaveBeenCalledTimes(1);
    const data = prisma.vehicle.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      plate: 'ABC1234',
      capacity: 14,
      type: 'EXTERNO',
    });
    expect(data.vehicleid).toMatch(/^TE-/);
    expect(data.ownerId).toBeUndefined();
    expect(data.company).toBeUndefined();
    expect(vehiculo.id).toBe(99);
  });

  it('si la placa ya existe devuelve ese vehículo y no crea otro', async () => {
    const { prisma, servicio } = preparar({
      id: 7,
      vehicleid: 'VI-003',
      plate: 'ABC1234',
      capacity: 12,
      type: 'INTERNO',
    });

    const vehiculo: any = await servicio.registrarVehiculoRapido({
      plate: 'ABC1234',
      capacity: 99,
    });

    expect(vehiculo.id).toBe(7);
    expect(vehiculo.capacity).toBe(12);
    expect(prisma.vehicle.create).not.toHaveBeenCalled();
  });

  it('rechaza una placa con formato inválido', async () => {
    const { prisma, servicio } = preparar();

    await expect(
      servicio.registrarVehiculoRapido({ plate: '12ABCD', capacity: 10 }),
    ).rejects.toMatchObject({ code: 'PLACA_INVALIDA' });
    expect(prisma.vehicle.create).not.toHaveBeenCalled();
  });
});

describe('VentasService.findAll', () => {
  it('lista solo las activas: el borrado es lógico', async () => {
    const prisma = crearPrisma();
    await crearServicio(prisma).findAll({});

    expect(prisma.ventaCantera.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { isActive: true } }),
    );
  });

  it('filtra por cliente comprador y por orden', async () => {
    const prisma = crearPrisma();
    await crearServicio(prisma).findAll({ compradorId: 4, ordenId: 9 } as any);

    const where = prisma.ventaCantera.findMany.mock.calls[0][0].where;
    expect(where.compradorId).toBe(4);
    expect(where.ordenId).toBe(9);
  });

  it('filtra por capturedAt, la hora real del despacho, no por createdAt', async () => {
    const prisma = crearPrisma();
    await crearServicio(prisma).findAll({
      desde: '2026-09-01',
      hasta: '2026-09-30',
    } as any);

    const where = prisma.ventaCantera.findMany.mock.calls[0][0].where;
    expect(where.capturedAt).toBeDefined();
    expect(where.createdAt).toBeUndefined();
  });

  it('toma el rango de fechas en hora de Ecuador, no en UTC', async () => {
    // Con `new Date('2026-09-30')` el límite superior caía a las 19:00 del día
    // 29 en Ecuador y el filtro dejaba fuera casi todo el último día del rango.
    const prisma = crearPrisma();
    await crearServicio(prisma).findAll({
      desde: '2026-09-01',
      hasta: '2026-09-30',
    } as any);

    const where = prisma.ventaCantera.findMany.mock.calls[0][0].where;
    expect(where.capturedAt.gte.toISOString()).toBe('2026-09-01T05:00:00.000Z');
    expect(where.capturedAt.lte.toISOString()).toBe('2026-10-01T04:59:59.999Z');
  });

  it('respeta una fecha que ya trae hora explícita', async () => {
    const prisma = crearPrisma();
    await crearServicio(prisma).findAll({
      desde: '2026-09-01T12:00:00.000Z',
    } as any);

    const where = prisma.ventaCantera.findMany.mock.calls[0][0].where;
    expect(where.capturedAt.gte.toISOString()).toBe('2026-09-01T12:00:00.000Z');
  });

  it('ordena por capturedAt descendente', async () => {
    const prisma = crearPrisma();
    await crearServicio(prisma).findAll({});

    expect(prisma.ventaCantera.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: { capturedAt: 'desc' } }),
    );
  });

  it('vincula las ventas cuyo vehículo se registró después del despacho', async () => {
    const prisma = crearPrisma();
    prisma.ventaCantera.findMany.mockResolvedValue([
      { id: 1, vehicleId: null, vehicleIdText: 'mfb0942', plate: null, vehicle: null },
      { id: 2, vehicleId: null, vehicleIdText: 'NO-EXISTE', plate: null, vehicle: null },
    ]);
    prisma.vehicle.findMany.mockResolvedValue([
      {
        id: 40,
        vehicleid: 'TE-00012',
        plate: 'MFB0942',
        type: 'EXTERNO',
        driver: { name: 'Pedro Loor' },
      },
    ]);

    const ventas = await crearServicio(prisma).findAll({});

    expect(prisma.ventaCantera.updateMany).toHaveBeenCalledWith({
      where: { id: { in: [1] }, vehicleId: null },
      data: { vehicleId: 40, plate: 'MFB0942', driverName: 'Pedro Loor' },
    });
    expect(ventas[0]).toMatchObject({
      vehicleId: 40,
      plate: 'MFB0942',
      vehicle: { vehicleid: 'TE-00012' },
    });
    // La que sigue sin estar en el catálogo queda igual, con su alerta.
    expect(ventas[1].vehicleId).toBeNull();
  });

  it('no consulta vehículos si todas las ventas ya están vinculadas', async () => {
    const prisma = crearPrisma();
    prisma.ventaCantera.findMany.mockResolvedValue([
      { id: 1, vehicleId: 7, vehicleIdText: 'VI-003', plate: 'MMM0000' },
    ]);

    await crearServicio(prisma).findAll({});

    expect(prisma.vehicle.findMany).not.toHaveBeenCalled();
  });
});

describe('VentasService.update', () => {
  it('al corregir los m3 de una venta sin orden, no toca ninguna orden', async () => {
    const prisma = crearPrisma();
    prisma.ventaCantera.findUnique.mockResolvedValue({
      id: 1,
      m3: 12.5,
      materialId: 5,
      canteraId: 2,
      ordenId: null,
      ordenItemId: null,
    });
    prisma.ventaCantera.update.mockResolvedValue({
      id: 1,
      m3: 20,
      ordenId: null,
    });
    const ordenes = crearOrdenes();

    await crearServicio(prisma, crearStock(), ordenes).update(1, {
      m3: 20,
    } as any);

    expect(ordenes.recalcularEstadoOrden).not.toHaveBeenCalled();
  });

  it('al corregir los m3 de una venta con orden, recalcula el estado de esa orden', async () => {
    // Es lo que hace que una corrección administrativa pueda completar una
    // orden sola, o dejarla de completar si el m3 baja.
    const prisma = crearPrisma();
    prisma.ventaCantera.findUnique.mockResolvedValue({
      id: 1,
      m3: 12.5,
      materialId: 5,
      canteraId: 2,
      ordenId: 9,
      ordenItemId: 3,
    });
    prisma.ventaCantera.update.mockResolvedValue({ id: 1, m3: 20, ordenId: 9 });
    const ordenes = crearOrdenes();

    await crearServicio(prisma, crearStock(), ordenes).update(1, {
      m3: 20,
    } as any);

    expect(ordenes.recalcularEstadoOrden).toHaveBeenCalledWith(prisma, 9);
    expect(ordenes.recalcularEstadoOrden).toHaveBeenCalledTimes(1);
  });

  it('editar solo la observación, sin tocar m3 ni material, no recalcula la orden', async () => {
    const prisma = crearPrisma();
    prisma.ventaCantera.findUnique.mockResolvedValue({
      id: 1,
      m3: 12.5,
      materialId: 5,
      canteraId: 2,
      ordenId: 9,
      ordenItemId: 3,
    });
    prisma.ventaCantera.update.mockResolvedValue({ id: 1, ordenId: 9 });
    const ordenes = crearOrdenes();
    const stock = crearStock();

    await crearServicio(prisma, stock, ordenes).update(1, {
      observation: 'corregido',
    } as any);

    expect(ordenes.recalcularEstadoOrden).not.toHaveBeenCalled();
    expect(stock.ajustarSalida).not.toHaveBeenCalled();
  });

  it('cambiar solo el comprador no toca stock ni recalcula la orden', async () => {
    const prisma = crearPrisma();
    prisma.ventaCantera.findUnique.mockResolvedValue({
      id: 1,
      m3: 12.5,
      materialId: 5,
      canteraId: 2,
      ordenId: 9,
      ordenItemId: 3,
    });
    prisma.ventaCantera.update.mockResolvedValue({ id: 1, ordenId: 9 });
    const ordenes = crearOrdenes();
    const stock = crearStock();

    await crearServicio(prisma, stock, ordenes).update(1, {
      compradorId: 8,
    } as any);

    expect(ordenes.recalcularEstadoOrden).not.toHaveBeenCalled();
    expect(stock.ajustarSalida).not.toHaveBeenCalled();
  });

  it('cambiar el material de una venta libre (sin orden) mueve el stock sin tocar ninguna orden', async () => {
    const prisma = crearPrisma();
    prisma.ventaCantera.findUnique.mockResolvedValue({
      id: 1,
      m3: 12.5,
      materialId: 5,
      canteraId: 2,
      ordenId: null,
      ordenItemId: null,
    });
    prisma.ventaCantera.update.mockResolvedValue({ id: 1, materialId: 6 });
    const ordenes = crearOrdenes();
    const stock = crearStock();

    await crearServicio(prisma, stock, ordenes).update(1, {
      materialId: 6,
    } as any);

    expect(stock.ajustarSalida).toHaveBeenCalledWith(prisma, 1, {
      m3: 12.5,
      canteraId: 2,
      materialId: 6,
    });
    expect(ordenes.recalcularEstadoOrden).not.toHaveBeenCalled();
  });

  it('vincular una venta libre a una línea de orden exige el material y valida cupo', async () => {
    const prisma = crearPrisma();
    prisma.ventaCantera.findUnique.mockResolvedValue({
      id: 1,
      m3: 12.5,
      materialId: 5,
      canteraId: 2,
      ordenId: null,
      ordenItemId: null,
    });
    prisma.ventaCantera.update.mockResolvedValue({ id: 1, materialId: 6, ordenId: 9 });
    const ordenes = crearOrdenes();
    ordenes.resolverOrdenItem.mockResolvedValue({
      ordenId: 9,
      constSiteId: 20,
      materialId: 6,
    });
    const stock = crearStock();

    await crearServicio(prisma, stock, ordenes).update(1, {
      materialId: 6,
      ordenItemId: 30,
    } as any);

    expect(ordenes.resolverOrdenItem).toHaveBeenCalledWith(prisma, 30, 12.5);
    expect(prisma.ventaCantera.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ ordenId: 9, ordenItemId: 30 }),
      }),
    );
    expect(ordenes.recalcularEstadoOrden).toHaveBeenCalledWith(prisma, 9);
  });

  it('rechaza vincular a una línea de orden cuyo material no coincide', async () => {
    const prisma = crearPrisma();
    prisma.ventaCantera.findUnique.mockResolvedValue({
      id: 1,
      m3: 12.5,
      materialId: 5,
      canteraId: 2,
      ordenId: null,
      ordenItemId: null,
    });
    const ordenes = crearOrdenes();
    ordenes.resolverOrdenItem.mockResolvedValue({
      ordenId: 9,
      constSiteId: 20,
      materialId: 7, // no coincide con materialId: 6
    });

    await expect(
      crearServicio(prisma, crearStock(), ordenes).update(1, {
        materialId: 6,
        ordenItemId: 30,
      } as any),
    ).rejects.toMatchObject({ code: 'MATERIAL_ORDEN_ITEM_NO_COINCIDE' });
  });

  it('rechaza mandar ordenItemId sin materialId', async () => {
    const prisma = crearPrisma();
    prisma.ventaCantera.findUnique.mockResolvedValue({
      id: 1,
      m3: 12.5,
      materialId: 5,
      canteraId: 2,
      ordenId: null,
      ordenItemId: null,
    });

    await expect(
      crearServicio(prisma, crearStock(), crearOrdenes()).update(1, {
        ordenItemId: 30,
      } as any),
    ).rejects.toMatchObject({ code: 'MATERIAL_REQUERIDO' });
  });

  it('rechaza cambiar el material de una venta ya vinculada a una orden sin decir qué pasa con esa línea', async () => {
    const prisma = crearPrisma();
    prisma.ventaCantera.findUnique.mockResolvedValue({
      id: 1,
      m3: 12.5,
      materialId: 5,
      canteraId: 2,
      ordenId: 9,
      ordenItemId: 3,
    });

    await expect(
      crearServicio(prisma, crearStock(), crearOrdenes()).update(1, {
        materialId: 6,
      } as any),
    ).rejects.toMatchObject({ code: 'ORDEN_ITEM_REQUERIDO' });
  });

  it('ordenItemId null desvincula la venta de la orden y mueve el stock', async () => {
    const prisma = crearPrisma();
    prisma.ventaCantera.findUnique.mockResolvedValue({
      id: 1,
      m3: 12.5,
      materialId: 5,
      canteraId: 2,
      ordenId: 9,
      ordenItemId: 3,
    });
    prisma.ventaCantera.update.mockResolvedValue({ id: 1, materialId: 6, ordenId: null });
    const ordenes = crearOrdenes();
    const stock = crearStock();

    await crearServicio(prisma, stock, ordenes).update(1, {
      materialId: 6,
      ordenItemId: null,
    } as any);

    expect(prisma.ventaCantera.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ ordenId: null, ordenItemId: null }),
      }),
    );
    expect(ordenes.recalcularEstadoOrden).toHaveBeenCalledWith(prisma, 9);
    expect(ordenes.resolverOrdenItem).not.toHaveBeenCalled();
  });
});

describe('VentasService.remove', () => {
  it('no borra la fila: la marca inactiva', async () => {
    const prisma = crearPrisma();
    prisma.ventaCantera.findUnique.mockResolvedValue({ id: 1, isActive: true });

    await crearServicio(prisma).remove(1);

    expect(prisma.ventaCantera.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { isActive: false },
    });
  });

  it('falla si la venta no existe', async () => {
    const prisma = crearPrisma();
    prisma.ventaCantera.findUnique.mockResolvedValue(null);

    await expect(crearServicio(prisma).remove(99)).rejects.toThrow(
      'LA VENTA NO EXISTE',
    );
  });

  it('al anular una venta que pertenecía a una orden, recalcula el estado de esa orden', async () => {
    // Es lo que hace que anular la venta que había completado una orden la
    // devuelva sola a ABIERTA: ahora sí queda saldo otra vez.
    const prisma = crearPrisma();
    prisma.ventaCantera.findUnique.mockResolvedValue({ id: 1, isActive: true });
    prisma.ventaCantera.update.mockResolvedValue({
      id: 1,
      isActive: false,
      ordenId: 9,
    });
    const ordenes = crearOrdenes();

    await crearServicio(prisma, crearStock(), ordenes).remove(1);

    expect(ordenes.recalcularEstadoOrden).toHaveBeenCalledWith(prisma, 9);
  });
});

describe('VentasService.reporteConsumo', () => {
  it('agrupa por vehículo usando el texto tecleado, para no perder los no vinculados', async () => {
    const prisma = crearPrisma();
    prisma.ventaCantera.findMany.mockResolvedValue([
      {
        id: 1,
        canteraId: 2,
        materialId: 5,
        m3: 10,
        vehicleId: null,
        vehicleIdText: 'NO-EXISTE',
        plate: null,
        cantera: { nombre: 'La Chispa' },
        material: { materialType: 'ARENA_FINA' },
      },
      {
        id: 2,
        canteraId: 2,
        materialId: 5,
        m3: 5,
        vehicleId: 7,
        vehicleIdText: 'VI-003',
        plate: 'MMM0000',
        cantera: { nombre: 'La Chispa' },
        material: { materialType: 'ARENA_FINA' },
      },
    ]);

    const reporte = await crearServicio(prisma).reporteConsumo({});

    expect(reporte.totales).toEqual({ viajes: 2, m3: 15 });
    expect(reporte.porVehiculo).toHaveLength(2);
    // El vehículo sin vincular igual queda contabilizado.
    expect(reporte.porVehiculo.map((v) => v.id)).toContain('NO-EXISTE');
    expect(reporte.porCantera).toHaveLength(1);
    expect(reporte.porCantera[0].m3).toBe(15);
  });
});
