/// <reference types="vite/client" />
/// <reference types="vite-plugin-glsl/ext" />

declare module 'alea' {
  type AleaPRNG = (() => number) & {
    next: () => number;
    uint32: () => number;
    fract53: () => number;
    exportState: () => [number, number, number, number];
    importState: (state: [number, number, number, number]) => void;
  };
  function alea(...seeds: Array<string | number>): AleaPRNG;
  export = alea;
}
