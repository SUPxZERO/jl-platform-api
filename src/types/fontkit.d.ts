declare module 'fontkit' {
  import type { Font } from 'pdf-lib/cjs/types/fontkit.js';
  export function create(buffer: Uint8Array, postscriptName?: string): Font;
}
