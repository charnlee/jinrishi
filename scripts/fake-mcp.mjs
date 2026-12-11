// 测试用的最小 MCP 服务器（stdio，按行收发 JSON-RPC），提供一个 echo 工具。
import readline from 'node:readline';

const send = (msg) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
	let req;
	try {
		req = JSON.parse(line);
	} catch {
		return;
	}
	if (req.id === undefined) return; // 通知不用回
	switch (req.method) {
		case 'initialize':
			return send({ id: req.id, result: { protocolVersion: req.params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake-mcp', version: '1.0.0' } } });
		case 'tools/list':
			return send({ id: req.id, result: { tools: [{ name: 'echo', description: 'Echo the given text back.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }] } });
		case 'tools/call':
			return send({ id: req.id, result: { content: [{ type: 'text', text: `echo: ${req.params?.arguments?.text ?? ''}` }] } });
		case 'ping':
			return send({ id: req.id, result: {} });
		default:
			return send({ id: req.id, error: { code: -32601, message: 'Method not found' } });
	}
});
