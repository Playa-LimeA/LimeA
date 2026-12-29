// Vite embeds the standalone indicator stylesheet in the main bundle.
declare module '*.css?raw' {
  const stylesheet: string;
  export default stylesheet;
}
