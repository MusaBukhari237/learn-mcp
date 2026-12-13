// The shared skill's files are imported as text (Vite's ?raw), so they ship inside the Worker.
declare module "*.md?raw" {
  const text: string;
  export default text;
}
