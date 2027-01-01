import { contracts } from './src/contracts'

await Bun.write(new URL('../../docs/mcp-v2-tools.json', import.meta.url), JSON.stringify(contracts, null, 2) + '\n')
