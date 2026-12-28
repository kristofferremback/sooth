import { codegenNativeComponent, type HostComponent, type ViewProps } from "react-native"

interface NativeProps extends ViewProps {
  /** `rest`, `talking` or `written`. */
  expression: string
}

export default codegenNativeComponent<NativeProps>("SoothStone") as HostComponent<NativeProps>
