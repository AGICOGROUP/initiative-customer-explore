export function needsContactFill<T extends { phone: string; email: string }>(company: { contacts: T[] }): boolean {
  if (!company.contacts.length) return true
  return !company.contacts.some((contact) => contact.phone.trim() || contact.email.trim())
}
