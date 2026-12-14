export function needsContactFill(company: { contacts: { phone: string; email: string }[] }): boolean {
  if (!company.contacts.length) return true
  return !company.contacts.some((contact) => contact.phone.trim() || contact.email.trim())
}
