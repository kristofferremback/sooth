import { codegenNativeComponent, type HostComponent, type ViewProps } from "react-native"

interface NativeProps extends ViewProps {
  /** `rest`, `chewing` or `written`. */
  expression: string
}

export default codegenNativeComponent<NativeProps>("SoothStone") as HostComponent<NativeProps>
