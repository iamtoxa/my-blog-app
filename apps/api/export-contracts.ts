import { contracts, producerContracts } from './src/contracts'

await Bun.write(new URL('../../docs/mcp-v2-tools.json', import.meta.url), JSON.stringify([...contracts, ...producerContracts], null, 2) + '\n')
