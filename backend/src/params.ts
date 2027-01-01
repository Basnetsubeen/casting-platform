/** The id in a route such as /things/:id. */
export const idOf = (req: { params: unknown }) => (req.params as { id: string }).id;
