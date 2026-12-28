/** Hermes has it, but React Native's types don't. */
declare class TextDecoder {
  decode(bytes: Uint8Array): string
}
