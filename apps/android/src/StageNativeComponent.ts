import { codegenNativeComponent, type CodegenTypes, type HostComponent, type ViewProps } from "react-native"

/** What `fly` works out, for the view that plays it. */
export interface NativeFlight {
  id: CodegenTypes.Int32
  stepMs: CodegenTypes.Double
  /** The `name` of the cell that the stone is in, and that its numbers are measured from. */
  place: string
  /** It is drawn under everything, except for its mouth. */
  under: boolean
  lands: CodegenTypes.Int32
  /** The list goes here at once, and the shifts make up for it. Negative to leave it alone. */
  scrollTo: CodegenTypes.Double
  bands: ReadonlyArray<CodegenTypes.Int32>
  body: string
  dock: string
  numbers: ReadonlyArray<CodegenTypes.Double>
}

interface NativeProps extends ViewProps {
  flight?: Readonly<NativeFlight>
  /** `rest` or `chewing`. */
  expression?: string
}

export default codegenNativeComponent<NativeProps>("SoothStage") as HostComponent<NativeProps>
