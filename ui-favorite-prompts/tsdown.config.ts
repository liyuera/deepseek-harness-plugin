/**
 * Builds the host bundle (lib/index.js) and the browser bundle (lib/client.js)
 * with this package's self-contained helper. Build with `npm run build`
 * (`tsc -p tsconfig.json && tsdown --config-loader tsx`) from this directory.
 */
import { clientBundleConfig, nodeLibraryConfig } from './build/client-bundle.ts'

export default [
  nodeLibraryConfig('@liyuera/dsh-favorite-prompts', ['lib/types/index.js']),
  clientBundleConfig('@liyuera/dsh-favorite-prompts'),
]
