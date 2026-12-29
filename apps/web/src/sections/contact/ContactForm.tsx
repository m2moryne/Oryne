import { Field, FormspreeForm } from './FormspreeForm'

/** The contact form: posts to Formspree, which emails it to Oryne. */
export function ContactForm() {
  return (
    <FormspreeForm
      endpoint="https://formspree.io/f/xaejvkbj"
      subject="A conversation with Oryne (website contact form)"
      labelledBy="contact-form-title"
    >
      <Field label="Name" name="name" autoComplete="name" />
      <Field label="Email" name="email" type="email" autoComplete="email" />
      <Field label="Company" name="company" autoComplete="organization" optional />
    </FormspreeForm>
  )
}
