/** Set while a page has edits that would be lost. The console asks before any link is followed. */
let question: string | null = null;
export const guardLeaving = (text: string | null) => { question = text; };
export const mayLeave = () => !question || confirm(question);
