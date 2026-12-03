import 'dotenv/config';
import { config } from '../src/config/index.js';
import { initializeTools } from '../src/tools/index.js';
import { runTool } from '../src/tools/registry.js';

const query = process.argv.slice(2).join(' ').trim() || 'What is the capital of France?';

async function main() {
  initializeTools();

  console.log(`Model: ${config.gemini.model}`);
  console.log(`Web search enabled: ${config.features.webSearch}`);
  console.log(`Query: ${query}\n`);

  const result = await runTool({ name: 'web_search', args: { query }, context: {} });

  if (result.status !== 'ok') {
    console.log(`FAILED: ${result.error}`);
    process.exitCode = 1;
    return;
  }

  const { provider, answer, sources, note } = result.result;
  console.log(`Provider: ${provider}`);
  if (note) console.log(`Note: ${note}`);
  console.log(`\n${answer}`);

  if (sources?.length) {
    console.log('\nSources:');
    for (const source of sources) console.log(`- ${source.title}: ${source.url}`);
  }
}

main();
