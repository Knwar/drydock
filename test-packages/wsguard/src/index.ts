export default {
  hooks: {
    'workspace.create.before': async (payload: any) => {
      if (payload.workspace.name === 'Forbidden') return { veto: { code: 'forbidden-name', message: 'that name is not allowed' } };
      return { value: { ...payload, workspace: { ...payload.workspace, description: `${payload.workspace.description ?? ''} (checked)`.trim() } } };
    },
    'workspace.create.after': async () => {},
  },
};
