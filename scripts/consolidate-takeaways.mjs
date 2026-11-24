import { readFile } from 'node:fs/promises';
import { labelGuide } from './takeaway-labels.mjs';

const [file] = process.argv.slice(2);
if (!file || !process.env.OPENAI_API_KEY) throw new Error('Supply a takeaways file and OPENAI_API_KEY.');
const { takeaways } = JSON.parse(await readFile(file, 'utf8'));
if (!Array.isArray(takeaways) || !takeaways.length || takeaways.some(t => typeof t?.text !== 'string' || !t.text.trim())) {
  throw new Error('Expected a nonempty array of takeaways with text.');
}
const task = await readFile(new URL('../prompts/consolidate-takeaways.md', import.meta.url), 'utf8');
const instructions = `${task}\nUse the following definitions to interpret kind and scope. The labels are hints, not evidence.\n\n${labelGuide}`;
const response = await fetch('https://api.openai.com/v1/responses', {
  method: 'POST', headers: { authorization: `Bearer ${process.env.OPENAI_API_KEY}`, 'content-type': 'application/json' },
  body: JSON.stringify({ model: 'gpt-6.1-sol', store: false, instructions, input: JSON.stringify(takeaways) }),
  signal: AbortSignal.timeout(85000),
});
if (!response.ok) throw new Error(`OpenAI returned HTTP ${response.status}.`);
const result = await response.json();
if (result.status !== 'completed') throw new Error(`Response did not complete: ${result.status}`);
const passage = result.output.flatMap(item => item.content ?? []).filter(part => part.type === 'output_text')
  .map(part => part.text).join(' ').trim();
if (!passage) throw new Error('No passage returned.');
console.log(JSON.stringify({ consolidation: { passage }, takeaways }, null, 2));
