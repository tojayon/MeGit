export type DevelopmentResourceReference = {
  category: 'storage' | 'credentials';
  resourceId: string;
};

export interface BucketConfiguration {
  name: string;
  endpoint: string;
  region: string;
  bucket: string;
  prefix: string;
  forcePathStyle: boolean;
  credentialRef?: {
    resourceId: string;
    accessKeyFieldId: string;
    secretKeyFieldId: string;
  };
}

export type CredentialFieldType = 'text' | 'url' | 'password';

export interface CredentialField {
  id: string;
  key: string;
  label: string;
  type: CredentialFieldType;
  sensitive: boolean;
  copyAllowed: boolean;
  hasValue: boolean;
}

export interface CredentialResource {
  id: string;
  name: string;
  provider: string;
  fields: CredentialField[];
}

export interface BucketResource extends BucketConfiguration {
  id: string;
  hasCredentials: boolean;
  check?: { at: number; ok: boolean };
  repositories: string[];
}

export interface ResourceBinding {
  resourceId: string;
  purpose: string;
  variablePrefix: string;
}

export interface DevelopmentResourceView {
  revision: string;
  available: boolean;
  resources: BucketResource[];
  credentials: CredentialResource[];
  bindings: ResourceBinding[];
}
