// A note may mention unrelated links. Only exact known media URLs can establish identity.
export function instagramLink(raw: string) {
  if (!/^https?:\/\/(?:www\.|m\.)?instagram\.com\//i.test(raw)) return null
  const path = raw.split(/[?#]/, 1)[0].replace(/^https?:\/\/[^/]+/i, '')
  const match = /^\/(p|reels?|tv)\/([\w-]+)\/?$/.exec(path)
  if (!match) return null
  const kind = match[1] === 'reels' ? 'reel' : match[1]
  return `https://www.instagram.com/${kind}/${match[2]}/`
}
