import { generateReply } from '../src/agent/geminiService.js';
import { buildSystemInstruction } from '../src/agent/prompt.js';

const CASES = [
  { label: 'English', text: 'Explain in two sentences what an AI agent is.' },
  { label: 'Hindi', text: 'मुझे दो वाक्यों में बताओ कि AI एजेंट क्या है।' },
  { label: 'Gujarati', text: 'મને બે વાક્યમાં સમજાવો કે AI એજન્ટ શું છે.' },
  {
    label: 'Hinglish',
    text: 'Bhai, WhatsApp business ke liye AI ko simple tarike se kaise use kar sakte hain?',
  },
];

async function main() {
  console.log(`Model: ${process.env.GEMINI_MODEL || '(from config)'}\n`);

  for (const testCase of CASES) {
    process.stdout.write(`[${testCase.label}] generating... `);
    try {
      const result = await generateReply({
        systemInstruction: buildSystemInstruction(),
        contents: [{ role: 'user', parts: [{ text: testCase.text }] }],
        maxOutputTokens: 300,
      });
      console.log('OK\n');
      console.log(result.text);
      console.log('\n' + '-'.repeat(60) + '\n');
    } catch (error) {
      console.log('FAILED');
      console.log(`  ${error.message}\n`);
      process.exitCode = 1;
    }
  }
}

main();
