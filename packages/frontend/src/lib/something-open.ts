const OPEN = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

/** Whether a dialog, a menu or a list is open over the page, which leaving or loading it would take away. */
export const somethingOpen = () => document.querySelector(OPEN) !== null;
