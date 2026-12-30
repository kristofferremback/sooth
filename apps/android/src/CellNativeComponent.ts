import { codegenNativeComponent, type CodegenTypes, type HostComponent, type ViewProps } from "react-native"

interface NativeProps extends ViewProps {
  /** Where the stone can be. What is in it is only seen inside of the stone. */
  name?: string
  /** Also draws the dock. */
  dock?: boolean
  /** Its place in the list, which moves it when the stone makes room there. */
  order?: CodegenTypes.WithDefault<CodegenTypes.Int32, -2>
  /** Goes away under the stone, and comes back when that has left. */
  covered?: boolean
}

export default codegenNativeComponent<NativeProps>("SoothCell") as HostComponent<NativeProps>
