/**
 * Puts a text on the clipboard, and throws when the browser takes neither way.
 * The new way is there over HTTPS only. Many servers at home or in an office
 * are opened by plain HTTP, so without it the text goes through a field.
 */
export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    // Not over HTTPS, or refused.
  }
  const focused = document.activeElement;
  const field = document.createElement("textarea");
  field.value = text;
  field.readOnly = true; // keeps the keyboard of a phone away
  // An iPhone zooms in on a field with letters under 16 px.
  field.style.cssText = "position:fixed;top:0;opacity:0;font-size:16px";
  // An open dialog takes the focus back from everything outside of it.
  (focused?.closest('[role="dialog"], [role="menu"]') ?? document.body).append(field);
  field.focus({ preventScroll: true }); // the field is at the top of a dialog that may be scrolled
  field.select();
  field.setSelectionRange(0, text.length); // an iPhone needs this one
  const copied = document.execCommand("copy");
  field.remove();
  if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  if (!copied) throw new Error("The browser did not copy the text");
}
