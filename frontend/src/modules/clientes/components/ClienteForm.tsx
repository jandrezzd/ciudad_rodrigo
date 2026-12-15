import { FormEvent, useState, useEffect } from 'react';
import { Input } from '@/shared/components/Input';
import { Select } from '@/shared/components/Select';
import { Button } from '@/shared/components/Button';
import { SearchableSelect } from '@/shared/components/SearchableSelect/SearchableSelect';
import {
  ECUADOR_LOCATIONS,
  cantonesDe,
  resolverCanton,
  resolverProvincia,
} from '@/shared/constants/ecuador-locations';
import { Cliente, ClienteFormData } from '../types';
import { isValidCedula, isValidPhone, isValidRuc, sanitizeNumeric } from '@/shared/utils/validation';

interface ClienteFormProps {
  cliente?: Cliente;
  onSubmit: (data: ClienteFormData) => Promise<void>;
  onCancel: () => void;
}

/**
 * RUC de persona natural = cédula + "001" (tercer dígito 0–5). Si la cédula
 * está vacía se completa sola; las sociedades (tercer dígito 6 o 9) no.
 */
const cedulaDesdeRuc = (ruc: string): string | null =>
  /^\d{2}[0-5]\d{7}001$/.test(ruc) ? ruc.slice(0, 10) : null;

type Errores = { type?: string; ruc?: string; cedula?: string; phone?: string };

export const ClienteForm = ({ cliente, onSubmit, onCancel }: ClienteFormProps) => {
  const [formData, setFormData] = useState<ClienteFormData>({
    name: cliente?.name || '',
    ruc: cliente?.ruc || '',
    cedula: cliente?.cedula || '',
    companyname: cliente?.companyname || '',
    province: resolverProvincia(cliente?.province),
    canton: resolverCanton(cliente?.province, cliente?.canton),
    address: cliente?.address || '',
    // Nuevo cliente: sin tipo hasta que el usuario elija Interno o Externo.
    type: cliente?.type || '',
    email: cliente?.email || '',
    phone: cliente?.phone || '',
    isActive: cliente ? (cliente.isActive === true || String(cliente.isActive) === 'true' || Number(cliente.isActive) === 1) : true,
  });

  useEffect(() => {
    setFormData({
      name: cliente?.name || '',
      ruc: cliente?.ruc || '',
      cedula: cliente?.cedula || '',
      companyname: cliente?.companyname || '',
      province: resolverProvincia(cliente?.province),
      canton: resolverCanton(cliente?.province, cliente?.canton),
      address: cliente?.address || '',
      type: cliente?.type || '',
      email: cliente?.email || '',
      phone: cliente?.phone || '',
      isActive: cliente ? (cliente.isActive === true || String(cliente.isActive) === 'true' || Number(cliente.isActive) === 1) : true,
    });
  }, [cliente]);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errors, setErrors] = useState<Errores>({});

  const handleChange = (field: keyof ClienteFormData, value: string | boolean) => {
    setFormData((prev) => {
      const next = { ...prev, [field]: value };
      if (field === 'province') {
        next.canton = '';
      }
      if (field === 'ruc' && typeof value === 'string' && !prev.cedula.trim()) {
        const cedula = cedulaDesdeRuc(value);
        if (cedula) next.cedula = cedula;
      }
      return next;
    });
    // Escribir el RUC o la cédula limpia también el aviso "ingrese uno de los dos".
    if ((field === 'ruc' || field === 'cedula') && (errors.ruc || errors.cedula)) {
      setErrors((prev) => ({ ...prev, ruc: undefined, cedula: undefined }));
    }
    if (field === 'phone' && errors.phone) {
      setErrors((prev) => ({ ...prev, phone: undefined }));
    }
    if (field === 'type' && errors.type) {
      setErrors((prev) => ({ ...prev, type: undefined }));
    }
  };

  // En la base sigue siendo PUBLICO/PRIVADO; en pantalla, Externo/Interno.
  const esPublico = formData.type === 'PUBLICO';

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const ruc = formData.ruc.trim();
    const cedula = formData.cedula.trim();
    if (!formData.type) {
      setErrors({ type: 'Seleccione el tipo de cliente: Interno o Externo.' });
      return;
    }
    if (!ruc && !cedula) {
      setErrors({
        ruc: 'Ingrese el RUC o la cédula.',
        cedula: 'Ingrese el RUC o la cédula.',
      });
      return;
    }
    if (esPublico && !ruc) {
      setErrors({ ruc: 'Un cliente externo debe tener RUC.' });
      return;
    }
    if (ruc && !isValidRuc(ruc)) {
      setErrors({ ruc: 'El RUC debe tener 13 dígitos.' });
      return;
    }
    if (cedula && !isValidCedula(cedula)) {
      setErrors({ cedula: 'La cédula debe tener 10 dígitos.' });
      return;
    }
    const trimmedPhone = String(formData.phone ?? '').trim();
    if (trimmedPhone && !isValidPhone(trimmedPhone)) {
      setErrors({ phone: 'El teléfono debe tener 10 dígitos.' });
      return;
    }
    setIsSubmitting(true);
    try {
      await onSubmit({ ...formData, ruc, cedula });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Input
          label="RUC"
          value={formData.ruc}
          onChange={(e) => handleChange('ruc', sanitizeNumeric(e.target.value, 13))}
          inputMode="numeric"
          maxLength={13}
          error={errors.ruc}
          helperText={
            !errors.ruc
              ? esPublico
                ? '13 dígitos · obligatorio en clientes externos'
                : '13 dígitos · opcional si tiene cédula'
              : undefined
          }
          required={esPublico}
        />
        <Input
          label="Cédula"
          value={formData.cedula}
          onChange={(e) => handleChange('cedula', sanitizeNumeric(e.target.value, 10))}
          inputMode="numeric"
          maxLength={10}
          error={errors.cedula}
          helperText={!errors.cedula ? '10 dígitos · opcional si tiene RUC' : undefined}
        />
        <Input
          label="Razón Social"
          value={formData.companyname}
          onChange={(e) => handleChange('companyname', e.target.value)}
          required
        />
        <Select
          label="Tipo de Cliente"
          value={formData.type}
          onChange={(e) => handleChange('type', e.target.value)}
          options={[
            { value: 'PRIVADO', label: 'INTERNO' },
            { value: 'PUBLICO', label: 'EXTERNO' },
          ]}
          disabled={!!cliente}
          required
          error={errors.type}
          helperText={
            errors.type
              ? undefined
              : cliente
                ? 'No se puede cambiar: de él dependen su proveedor y sus vehículos.'
                : formData.type === 'PUBLICO'
                  ? 'Se creará su obra y su proveedor con esta razón social y RUC.'
                  : formData.type === 'PRIVADO'
                    ? 'Se creará su obra con esta razón social.'
                    : 'Obligatorio: elija Interno o Externo.'
          }
        />
        <Input
          label="Contacto del Cliente"
          value={formData.name}
          onChange={(e) => handleChange('name', e.target.value)}
        />
        <SearchableSelect
          label="Provincia"
          options={Object.keys(ECUADOR_LOCATIONS).map((p) => ({ value: p, label: p }))}
          value={formData.province}
          onChange={(val) => handleChange('province', val)}
        />
        <SearchableSelect
          label="Cantón"
          options={cantonesDe(formData.province).map((c) => ({ value: c, label: c }))}
          value={formData.canton}
          onChange={(val) => handleChange('canton', val)}
        />
        <div className="md:col-span-2">
          <Input
            label="Dirección Completa"
            value={formData.address}
            onChange={(e) => handleChange('address', e.target.value)}
          />
        </div>
        <Input
          label="Email"
          type="email"
          value={formData.email || ''}
          onChange={(e) => handleChange('email', e.target.value)}
        />
        <Input
          label="Teléfono"
          value={formData.phone || ''}
          onChange={(e) => handleChange('phone', sanitizeNumeric(e.target.value, 10))}
          inputMode="numeric"
          maxLength={10}
          error={errors.phone}
          helperText={!errors.phone ? '10 dígitos' : undefined}
        />
        <div className="md:col-span-2">
          <div className="w-full md:w-1/2 md:pr-2">
            <Select
              label="Estado"
              value={formData.isActive ? 'true' : 'false'}
              onChange={(e) => handleChange('isActive', e.target.value === 'true')}
              options={[
                { value: 'true', label: 'Activo' },
                { value: 'false', label: 'Inactivo' },
              ]}
            />
          </div>
        </div>
      </div>

      <div className="flex justify-end gap-3 pt-4">
        <Button type="button" variant="outline" onClick={onCancel} className="!bg-red-300 dark:!bg-red-500/25 !text-red-800 dark:!text-red-300 hover:!bg-red-300 dark:hover:!bg-red-500/25 border-none">
          Cancelar
        </Button>
        <Button type="submit" variant="primary" isLoading={isSubmitting} className="!bg-blue-300 dark:!bg-blue-500/25 !text-blue-800 dark:!text-blue-300 hover:!bg-blue-300 dark:hover:!bg-blue-500/25 border-none">
          {cliente ? 'Actualizar' : 'Crear'} Cliente
        </Button>
      </div>
    </form>
  );
};
