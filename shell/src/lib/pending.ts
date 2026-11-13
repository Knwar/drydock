// A new workspace a package asked the user to start (an idea moved to a new
// workspace): the form opens filled in with it, and once the workspace is
// made, the package's tool is called with its id.
export interface PendingWorkspace {
  pkg: string;
  draft: { name?: string; description?: string; context?: string };
  then?: { tool: string; args: Record<string, unknown> };
}

let pending: PendingWorkspace | null = null;

export const setPendingWorkspace = (p: PendingWorkspace | null) => {
  pending = p;
};
export const takePendingWorkspace = (): PendingWorkspace | null => pending;
