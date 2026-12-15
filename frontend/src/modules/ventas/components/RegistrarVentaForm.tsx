import { FormEvent, useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { Info, Plus } from 'lucide-react';
import { Button } from '@/shared/components/Button';
import { Input } from '@/shared/components/Input';
import { Select } from '@/shared/components/Select';
import { SearchableSelect } from '@/shared/components/SearchableSelect/SearchableSelect';
import { formatNumber } from '@/shared/utils/format';
import { formatMaterialType } from '@/modules/materiales/utils/materialLabels';
import { useVehicles } from '@/modules/vehicles/hooks/useVehicles';
import { useTransportistas } from '@/modules/transportistas/hooks/useTransportistas';
import { ventasService } from '../services/ventasService';
import {
  CatalogoComprador,
  CatalogoOrden,
  FotoVentaCampo,
  VentaCantera,
  VentaQr,
  VehiculoVentaRapido,
} from '../types';

/** Ecuador no tiene horario de verano: siempre UTC-5. */
const OFFSET_ECUADOR = '-05:00';

/** "AAAA-MM-DDTHH:mm" de ahora en hora de Ecuador, para el input datetime-local. */
const ahoraEcuador = () =>
  new Date()
    .toLocaleString('sv-SE', { timeZone: 'America/Guayaquil' })
    .slice(0, 16)
    .replace(' ', 'T');

/** El valor del input se interpreta siempre en hora de Ecuador, no del navegador. */
const aIsoEcuador = (valor: string) => new Date(`${valor}:00${OFFSET_ECUADOR}`).toISOString();

const FOTOS: { campo: FotoVentaCampo; label: string }[] = [
  { campo: 'plate', label: 'Foto de la placa' },
  { campo: 'material', label: 'Foto del material' },
  { campo: 'driver', label: 'Foto del chofer' },
  { campo: 'vehicle', label: 'Foto del vehículo' },
];

/** Una orden abierta con el cliente y la obra a la que pertenece. */
interface OrdenOpcion {
  orden: CatalogoOrden;
  cliente: string;
  obra: string;
}

const mensajeError = (error: unknown, porDefecto = 'No se pudo registrar la venta') => {
  const mensaje = (error as { response?: { data?: { message?: string | string[] } } })
    ?.response?.data?.message;
  if (Array.isArray(mensaje)) return mensaje.join(', ');
  return mensaje || porDefecto;
};

/** Misma regla que Vehículos y el backend: 3 letras y 3 o 4 números, sin guion. */
const PLACA_COMPLETA = /^[A-Z]{3}\d{3,4}$/;

/** Formatea mientras se escribe, sin guion: "pbx-0123" → "PBX0123". */
const formatearPlaca = (texto: string) => {
  const limpio = texto.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const letras = limpio.slice(0, 3).replace(/[^A-Z]/g, '');
  const numeros = limpio.slice(letras.length).replace(/\D/g, '').slice(0, 4);
  return `${letras}${numeros}`;
};

interface RegistrarVentaFormProps {
  onClose: () => void;
  onRegistrada: (venta: VentaCantera) => void;
}

/**
 * Registro manual de una venta desde la web, para los vehículos que salieron
 * sin que nadie los registrara en la app. El backend la procesa igual que una
 * venta de la app: código VEN, descuento de la orden y del stock de la cantera.
 */
export const RegistrarVentaForm = ({ onClose, onRegistrada }: RegistrarVentaFormProps) => {
  // Se genera al abrir el formulario: un doble clic no registra la venta dos veces.
  const [uuid] = useState(() => crypto.randomUUID());
  const { vehicles } = useVehicles();
  const { transportistas } = useTransportistas();

  const [qrs, setQrs] = useState<VentaQr[]>([]);
  const [catalogo, setCatalogo] = useState<CatalogoComprador[]>([]);
  const [cargando, setCargando] = useState(true);

  const [fecha, setFecha] = useState(ahoraEcuador);
  const [qrcode, setQrcode] = useState('');
  const [ordenId, setOrdenId] = useState('');
  const [ordenItemId, setOrdenItemId] = useState('');
  const [placa, setPlaca] = useState('');
  const [m3, setM3] = useState('');
  const [transportistaId, setTransportistaId] = useState('');
  const [observacion, setObservacion] = useState('');
  const [fotos, setFotos] = useState<Partial<Record<FotoVentaCampo, File>>>({});
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [guardando, setGuardando] = useState(false);

  // Vehículo nuevo creado aquí mismo (solo placa y cubicaje).
  const [creandoVehiculo, setCreandoVehiculo] = useState(false);
  const [nuevaPlaca, setNuevaPlaca] = useState('');
  const [nuevoCubicaje, setNuevoCubicaje] = useState('');
  const [guardandoVehiculo, setGuardandoVehiculo] = useState(false);
  const [creados, setCreados] = useState<VehiculoVentaRapido[]>([]);

  useEffect(() => {
    let activo = true;
    Promise.all([ventasService.getQrs(), ventasService.getOrdenesAbiertas()])
      .then(([qrsData, catalogoData]) => {
        if (!activo) return;
        setQrs(qrsData);
        setCatalogo(catalogoData);
      })
      .catch((error) => {
        console.error(error);
        toast.error('No se pudieron cargar las canteras y las órdenes abiertas');
      })
      .finally(() => activo && setCargando(false));
    return () => {
      activo = false;
    };
  }, []);

  const canteraOptions = useMemo(
    () =>
      qrs
        .filter((q) => q.isActive)
        .map((q) => ({
          value: q.qrcode,
          label: `${q.cantera?.nombre ?? 'Cantera'} (${q.qrcode})`,
        })),
    [qrs]
  );

  const ordenes = useMemo(() => {
    const mapa = new Map<string, OrdenOpcion>();
    for (const cliente of catalogo) {
      for (const obra of cliente.obras) {
        for (const orden of obra.ordenes) {
          mapa.set(String(orden.ordenId), {
            orden,
            cliente: cliente.clientNombre,
            obra: obra.constSiteNombre,
          });
        }
      }
    }
    return mapa;
  }, [catalogo]);

  const ordenOptions = useMemo(
    () =>
      [...ordenes.entries()].map(([id, o]) => ({
        value: id,
        label: `${o.orden.codigo} — ${o.cliente} — ${o.obra}`,
      })),
    [ordenes]
  );

  const ordenElegida = ordenId ? ordenes.get(ordenId) : undefined;
  const itemElegido = ordenElegida?.orden.items.find(
    (i) => String(i.ordenItemId) === ordenItemId
  );

  const materialOptions = (ordenElegida?.orden.items ?? []).map((item) => ({
    value: String(item.ordenItemId),
    label: `${formatMaterialType(item.materialType)} · disponible ${formatNumber(item.disponibleM3)} m³`,
  }));

  /** Registrados + los creados en este formulario (sin repetir placa). */
  const vehiculosDisponibles = useMemo(() => {
    const porPlaca = new Map<string, { plate: string; vehicleid: string; capacity: number }>();
    for (const v of vehicles) {
      if (v.plate && v.isActive !== false) porPlaca.set(v.plate, v);
    }
    for (const v of creados) porPlaca.set(v.plate, v);
    return porPlaca;
  }, [vehicles, creados]);

  const placaOptions = useMemo(
    () =>
      [...vehiculosDisponibles.values()].map((v) => ({
        value: v.plate,
        label: `${v.plate} — ${v.vehicleid}`,
      })),
    [vehiculosDisponibles]
  );

  /** Al elegir el vehículo, si aún no hay m³ se propone su cubicaje. */
  const elegirPlaca = (valor: string) => {
    setPlaca(valor);
    limpiarError('placa');
    const capacidad = vehiculosDisponibles.get(valor)?.capacity;
    if (!m3 && capacidad && capacidad > 0) setM3(String(capacidad));
  };

  const crearVehiculo = async () => {
    const plate = formatearPlaca(nuevaPlaca);
    if (!PLACA_COMPLETA.test(plate)) {
      toast.error('La placa debe tener 3 letras y 3 o 4 números, sin guion (ABC123 o ABC1234)');
      return;
    }
    const capacidad = Number(nuevoCubicaje.replace(',', '.'));
    if (!(capacidad > 0)) {
      toast.error('Escriba el cubicaje (m³) mayor a cero');
      return;
    }

    setGuardandoVehiculo(true);
    try {
      const vehiculo = await ventasService.registrarVehiculo({ plate, capacity: capacidad });
      setCreados((prev) => [...prev.filter((v) => v.plate !== vehiculo.plate), vehiculo]);
      setPlaca(vehiculo.plate);
      limpiarError('placa');
      if (!m3) setM3(String(vehiculo.capacity));
      setCreandoVehiculo(false);
      setNuevaPlaca('');
      setNuevoCubicaje('');
      // Si la placa ya existía, el backend devuelve ese vehículo (no lo duplica).
      const yaExistia = vehicles.some((v) => v.plate === vehiculo.plate);
      toast.success(
        yaExistia
          ? `La placa ${vehiculo.plate} ya estaba registrada: se usa ese vehículo`
          : `Vehículo ${vehiculo.plate} creado (${vehiculo.vehicleid})`
      );
    } catch (error) {
      console.error(error);
      toast.error(mensajeError(error, 'No se pudo crear el vehículo'));
    } finally {
      setGuardandoVehiculo(false);
    }
  };

  const transportistaOptions = transportistas
    .filter((t) => t.isActive)
    .map((t) => ({ value: String(t.id), label: t.name }));

  const limpiarError = (campo: string) =>
    setErrores((prev) => (prev[campo] ? { ...prev, [campo]: '' } : prev));

  const elegirOrden = (valor: string) => {
    setOrdenId(valor);
    limpiarError('orden');
    const elegida = ordenes.get(valor);
    // Con una sola línea de material, se elige sola.
    const items = elegida?.orden.items ?? [];
    setOrdenItemId(items.length === 1 ? String(items[0].ordenItemId) : '');
    // Por defecto, el transportista de la orden (igual que en la app).
    setTransportistaId(elegida?.orden.transportista ? String(elegida.orden.transportista.id) : '');
  };

  const validar = () => {
    const nuevos: Record<string, string> = {};
    const m3Num = Number(m3);
    if (!fecha) nuevos.fecha = 'Indique la fecha y hora del despacho.';
    else if (new Date(aIsoEcuador(fecha)).getTime() > Date.now() + 5 * 60_000) {
      nuevos.fecha = 'La fecha no puede ser futura.';
    }
    if (!qrcode) nuevos.cantera = 'Seleccione la cantera.';
    if (!ordenId) nuevos.orden = 'Seleccione la orden.';
    if (!ordenItemId) nuevos.material = 'Seleccione el material de la orden.';
    if (!placa) nuevos.placa = 'Seleccione la placa del vehículo.';
    if (!(m3Num > 0)) nuevos.m3 = 'Los m³ deben ser mayores a cero.';
    else if (itemElegido && m3Num > itemElegido.disponibleM3 + 1e-6) {
      nuevos.m3 = `La orden solo tiene ${formatNumber(itemElegido.disponibleM3)} m³ disponibles de este material.`;
    }
    if (observacion.trim().length < 3) {
      nuevos.observacion = 'Indique el motivo del registro manual.';
    }
    setErrores(nuevos);
    return Object.keys(nuevos).length === 0;
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!validar()) return;

    setGuardando(true);
    try {
      const venta = await ventasService.createWeb({
        uuid,
        capturedAt: aIsoEcuador(fecha),
        qrcode,
        vehicleIdText: placa,
        m3: Number(m3),
        ordenItemId: Number(ordenItemId),
        transportistaId: transportistaId ? Number(transportistaId) : undefined,
        observation: observacion.trim(),
        fotos,
      });
      toast.success(venta.codigo ? `Venta ${venta.codigo} registrada` : 'Venta registrada');
      onRegistrada(venta);
      onClose();
    } catch (error) {
      console.error(error);
      toast.error(mensajeError(error));
    } finally {
      setGuardando(false);
    }
  };

  const vehiculo = vehicles.find((v) => v.plate === placa);

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="bg-blue-50 dark:bg-blue-500/10 border border-blue-200 dark:border-blue-500/30 rounded-lg p-3 flex gap-2">
        <Info size={18} className="text-blue-600 dark:text-blue-300 shrink-0 mt-0.5" />
        <p className="text-sm text-blue-900 dark:text-blue-200">
          Para vehículos que salieron sin registrarse en la app. La venta se procesa igual que una
          de la app: recibe su código VEN, descuenta de la orden y del stock de la cantera, y queda
          marcada como <strong>registrada en web</strong> con su usuario.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Input
          label="Fecha y hora del despacho"
          type="datetime-local"
          value={fecha}
          max={ahoraEcuador()}
          onChange={(e) => {
            setFecha(e.target.value);
            limpiarError('fecha');
          }}
          error={errores.fecha}
          required
        />
        <Select
          label="Cantera"
          options={canteraOptions}
          value={qrcode}
          onChange={(e) => {
            setQrcode(e.target.value);
            limpiarError('cantera');
          }}
          error={errores.cantera}
          disabled={cargando}
          required
        />
        <div className="md:col-span-2">
          <SearchableSelect
            label="Orden (cliente — obra)"
            placeholder={cargando ? 'Cargando órdenes…' : 'Buscar por código, cliente u obra'}
            options={ordenOptions}
            value={ordenId}
            onChange={elegirOrden}
            error={errores.orden}
            emptyMessage="No hay órdenes abiertas con saldo"
            disabled={cargando}
            required
          />
        </div>
        <Select
          label="Material"
          options={materialOptions}
          value={ordenItemId}
          onChange={(e) => {
            setOrdenItemId(e.target.value);
            limpiarError('material');
          }}
          error={errores.material}
          disabled={!ordenElegida}
          helperText={!ordenElegida ? 'Elija primero la orden' : undefined}
          required
        />
        <Input
          label="m³ despachados"
          type="number"
          step="0.01"
          min="0"
          value={m3}
          onChange={(e) => {
            setM3(e.target.value);
            limpiarError('m3');
          }}
          error={errores.m3}
          helperText={
            itemElegido && !errores.m3
              ? `Disponible en la orden: ${formatNumber(itemElegido.disponibleM3)} m³`
              : undefined
          }
          required
        />
        <div>
          <SearchableSelect
            label="Placa del vehículo"
            placeholder="Buscar placa"
            options={placaOptions}
            value={placa}
            onChange={elegirPlaca}
            error={errores.placa}
            emptyMessage="No está registrado: use “+ Vehículo nuevo”"
            required
          />
          {!creandoVehiculo && (
            <button
              type="button"
              onClick={() => setCreandoVehiculo(true)}
              className="mt-1 inline-flex items-center gap-1 text-sm text-blue-700 dark:text-blue-300 hover:underline"
            >
              <Plus size={14} /> Vehículo nuevo
            </button>
          )}
        </div>
        {creandoVehiculo && (
          <div className="md:col-span-2 border border-blue-200 dark:border-blue-500/30 bg-blue-50/50 dark:bg-blue-500/5 rounded-lg p-3 space-y-3">
            <p className="text-sm font-medium text-gray-800 dark:text-night-text">
              Vehículo nuevo
              <span className="ml-1 font-normal text-xs text-gray-500 dark:text-night-muted">
                Solo placa y cubicaje. El proveedor o la empresa se completan después en
                Vehículos.
              </span>
            </p>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-start">
              <Input
                label="Placa"
                placeholder="ABC1234"
                value={nuevaPlaca}
                maxLength={7}
                onChange={(e) => setNuevaPlaca(formatearPlaca(e.target.value))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.preventDefault();
                }}
              />
              <Input
                label="Cubicaje (m³)"
                type="number"
                step="0.01"
                min="0"
                value={nuevoCubicaje}
                onChange={(e) => setNuevoCubicaje(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.preventDefault();
                }}
              />
              <div className="flex gap-2 md:pt-6">
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  isLoading={guardandoVehiculo}
                  onClick={crearVehiculo}
                >
                  Crear y usar
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={guardandoVehiculo}
                  onClick={() => {
                    setCreandoVehiculo(false);
                    setNuevaPlaca('');
                    setNuevoCubicaje('');
                  }}
                >
                  Cancelar
                </Button>
              </div>
            </div>
          </div>
        )}
        <Select
          label="Transportista"
          options={transportistaOptions}
          value={transportistaId}
          onChange={(e) => setTransportistaId(e.target.value)}
          helperText={
            vehiculo?.driver?.name ? `Chofer del vehículo: ${vehiculo.driver.name}` : 'Opcional'
          }
        />
        <div className="md:col-span-2">
          <label className="block text-sm font-medium text-gray-700 dark:text-night-text mb-1">
            Observación / motivo <span className="text-red-500">*</span>
          </label>
          <textarea
            rows={2}
            maxLength={500}
            value={observacion}
            onChange={(e) => {
              setObservacion(e.target.value);
              limpiarError('observacion');
            }}
            placeholder="Ej.: el chofer salió sin registrar en la app, sin señal en la cantera…"
            className={`w-full px-3 py-2 border rounded-lg outline-none focus:ring-2 focus:ring-blue-500 bg-white dark:bg-night-input text-gray-900 dark:text-night-text ${
              errores.observacion
                ? 'border-red-500'
                : 'border-gray-300 dark:border-night-border'
            }`}
          />
          {errores.observacion && (
            <p className="text-sm text-red-600 dark:text-red-400 mt-1">{errores.observacion}</p>
          )}
        </div>
      </div>

      <div>
        <p className="text-sm font-medium text-gray-700 dark:text-night-text mb-2">
          Fotos (opcionales)
        </p>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {FOTOS.map(({ campo, label }) => (
            <label key={campo} className="block text-xs text-gray-600 dark:text-night-muted">
              {label}
              <input
                type="file"
                accept="image/*"
                className="mt-1 block w-full text-xs text-gray-700 dark:text-night-text file:mr-2 file:py-1 file:px-2 file:rounded file:border-0 file:bg-gray-100 dark:file:bg-night-raised"
                onChange={(e) => {
                  const archivo = e.target.files?.[0];
                  setFotos((prev) => {
                    const siguiente = { ...prev };
                    if (archivo) siguiente[campo] = archivo;
                    else delete siguiente[campo];
                    return siguiente;
                  });
                }}
              />
            </label>
          ))}
        </div>
      </div>

      <div className="flex justify-end gap-3 pt-2">
        <Button type="button" variant="outline" onClick={onClose} disabled={guardando}>
          Cancelar
        </Button>
        <Button type="submit" variant="primary" isLoading={guardando} disabled={cargando}>
          Registrar venta
        </Button>
      </div>
    </form>
  );
};
