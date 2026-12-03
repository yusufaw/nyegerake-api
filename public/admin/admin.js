'use strict';
document.querySelectorAll('[data-auto-submit]').forEach(select => select.addEventListener('change', () => {
  const entry = document.querySelector('[data-entry-form]');
  const dirty = entry && Array.from(entry.querySelectorAll('textarea')).some(input => input.value.trim());
  if (dirty && !window.confirm('Switch language and discard the text you entered?')) {
    select.value = entry.elements.pair.value;
    return;
  }
  select.form.requestSubmit();
}));
document.querySelectorAll('[data-js-hide]').forEach(element => { element.hidden = true; });
if (new URLSearchParams(window.location.search).get('saved') === '1') document.querySelector('[data-phrase-input]')?.focus();
