import NativeSooth from "./NativeSooth"

/** React Native's JavaScript doesn't have it, and Android does. Only what @sooth/protocol's writing.ts needs of it. */
class Segmenter {
  segment(text: string) {
    return NativeSooth.segmentsOf(text).map((segment) => ({ segment }))
  }
}

Object.assign(Intl, { Segmenter })
