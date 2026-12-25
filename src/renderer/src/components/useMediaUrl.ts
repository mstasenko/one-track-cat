import { useEffect, useState } from 'react'

export function useMediaUrl(path?: string): string {
  const [media, setMedia] = useState({ path, url: '' })
  useEffect(() => {
    let active = true
    if (path) void window.otc.getPathUrl(path)
      .then((url) => { if (active) setMedia({ path, url }) })
      .catch(() => undefined)
    return () => { active = false }
  }, [path])
  return media.path === path ? media.url : ''
}

/** Media URL of the bundled fur coat atlas every live avatar renderer draws with. */
export function useAvatarCoatUrl(): string {
  const [coatPath, setCoatPath] = useState<string | undefined>(undefined)
  useEffect(() => {
    let active = true
    void window.otc.avatar?.defaults().then((defaults) => {
      if (active) setCoatPath(defaults.coatPath)
    }).catch(() => undefined)
    return () => { active = false }
  }, [])
  return useMediaUrl(coatPath)
}
