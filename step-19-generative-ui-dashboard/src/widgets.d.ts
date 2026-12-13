// The widget bundles are imported as text (Vite's ?raw), built by `npm run build:widgets`.
declare module "*.html?raw" {
  const html: string;
  export default html;
}
