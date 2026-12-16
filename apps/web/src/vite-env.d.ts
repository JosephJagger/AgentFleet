/// <reference types="vite/client" />

declare module "virtual:login-locales" {
  const loaders: Record<string, () => Promise<Record<string, string>>>;
  export default loaders;
}

declare module "virtual:login-base.css";
