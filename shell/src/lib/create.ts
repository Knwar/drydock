// A record's display name: its title, else its id.

export const titleOf = (e: { id: string; props: Record<string, unknown> }) => (typeof e.props.title === 'string' && e.props.title.trim() ? e.props.title : e.id);
