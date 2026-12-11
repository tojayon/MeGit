export interface BucketConfiguration {
  name: string;
  endpoint: string;
  region: string;
  bucket: string;
  prefix: string;
  forcePathStyle: boolean;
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
  bindings: ResourceBinding[];
}
