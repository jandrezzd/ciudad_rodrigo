

export type ClienteType = 'PUBLICO' | 'PRIVADO' | 'PUBLIC' | 'PRIVATE';

export interface Cliente {
  id: string;
  name: string;
  /** RUC y/o cédula: al menos uno. Un cliente público siempre tiene RUC. */
  ruc: string | null;
  cedula?: string | null;
  companyname: string;
  province: string;
  canton: string;
  address: string;
  type: ClienteType;
  email?: string;
  phone?: string;
  isActive: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface ClienteFormData {
  name: string;
  /** Vacío = sin RUC (el backend lo guarda como null). */
  ruc: string;
  /** Vacío = sin cédula. */
  cedula: string;
  companyname: string;
  province: string;
  canton: string;
  address: string;
  /** '' = aún sin elegir (el formulario lo exige). PRIVADO = Interno, PUBLICO = Externo. */
  type: ClienteType | '';
  email?: string;
  phone?: string;
  isActive: boolean;
}
