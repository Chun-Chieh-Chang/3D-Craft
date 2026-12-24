// The MCP server on either engine, from one bundle: ENGINE=native puts the binding under every Kernel.load; run it from the repo root.
import { Kernel } from '@3db/kernel';
import { loadNativeOc } from '../../native/binding/native-oc';
if (process.env.ENGINE === 'native') {
  const { oc } = loadNativeOc();
  (Kernel as any).load = async () => new (Kernel as any)(oc);
}
await import('../../apps/mcp/src/main');
