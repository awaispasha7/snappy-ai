// The tool calls a chat model makes in one round: those that don't depend on each other run together, so two web searches
// take as long as one, and the answers go back in the order asked.
export type ToolCall = { id: string; name: string; args: string };
export type ToolAnswer = { role: "tool"; tool_call_id: string; content: string };

/**
 * `together`: whether calls to this tool may run beside others. The rest (a tool that changes something) run one after
 * another among themselves, in the order asked. Those that run together are started in the order asked too, so a counter
 * `run` raises before its first wait (a limit on searches, say) counts exactly as if they ran one by one. A tool that fails
 * answers with its error, `failed` when it has no words, and stops no other.
 */
export async function runToolCalls(
  calls: readonly ToolCall[],
  run: (name: string, args: string) => Promise<string>,
  opts: { together: (name: string) => boolean; failed: string },
): Promise<ToolAnswer[]> {
  let last: Promise<unknown> = Promise.resolve();
  return Promise.all(
    calls.map((c) => {
      const answer = async (): Promise<ToolAnswer> => {
        let content: string;
        try {
          content = await run(c.name, c.args || "{}");
        } catch (err) {
          content = `Error: ${err instanceof Error ? err.message : opts.failed}`;
        }
        return { role: "tool", tool_call_id: c.id, content };
      };
      if (opts.together(c.name)) return answer();
      const mine = last.then(answer);
      last = mine;
      return mine;
    }),
  );
}
