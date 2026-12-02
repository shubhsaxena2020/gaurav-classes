import { startTransition, type FormEvent } from "react";

/**
 * Submit handler for forms driven by useActionState. React 19 resets uncontrolled fields after a form
 * action finishes, which wipes what the user typed when the server answers with an error. Dispatching the
 * action ourselves keeps the fields as they were (the submit button's own name/value is still included).
 * `action` is passed too, so before the page has hydrated the form still posts to the server action (progressive
 * enhancement) instead of falling back to a plain GET that would put typed values, even passwords, in the URL.
 */
export function keepForm(action: (fd: FormData) => void) {
  return {
    action,
    onSubmit(e: FormEvent<HTMLFormElement>) {
      e.preventDefault();
      const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLElement | null;
      const fd = new FormData(e.currentTarget, submitter);
      startTransition(() => action(fd));
    },
  };
}
