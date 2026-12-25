interface Field {
  select(): void;
}

/**
 * Selects the text of a field that was just entered, so that typing replaces it. A click sets the
 * cursor only after the focus event, so the text is selected in the next frame. On a slow device
 * that frame comes after the first keys, which would be selected and typed over, or after the field
 * was left, and selecting takes the focus back. So the first key selects the text by itself, and
 * leaving the field ends it.
 */
export function selectOnEntry() {
  let frame = 0;
  const left = () => {
    cancelAnimationFrame(frame);
    frame = 0;
  };
  const select = (field: Field) => {
    left();
    field.select();
  };
  const entered = (field: Field) => {
    left();
    frame = requestAnimationFrame(() => select(field));
  };
  const keyPressed = (field: Field) => {
    if (frame) select(field);
  };
  return { entered, keyPressed, left };
}
