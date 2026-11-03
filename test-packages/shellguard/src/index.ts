export default {
  hooks: {
    'tool.call.before': async (payload: any) => {
      const { tool, args, caller } = payload;
      if (caller.kind !== 'agent') return;
      if (/^(Bash|shell|run_shell_command)$/.test(tool) && /rm\s+-rf/.test(String(args?.command ?? ''))) return { veto: { code: 'dangerous', message: `no rm -rf (asked by ${caller.id})` } };
      if (caller.id.startsWith('gemini-cli:') && tool === 'write_file') return { veto: { code: 'read-only', message: 'Gemini may not write files here' } };
    },
  },
};
