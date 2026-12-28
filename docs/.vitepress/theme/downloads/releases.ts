/**
 * 下载中心：发布版本的附件解析与整理
 *
 * 移植自 ICC 下载站 (js/releases.js) 的数据处理部分，渲染交给 Vue 组件。
 */
import type { ReleaseSource, ReleaseSourceMode, Repo } from './config'
import type { GitHubAsset, GitHubRelease } from './network'

export interface AssetMeta {
  name: string
  size: number
  url: string
  repo: Repo
  version: string | null
  arch: 'x64' | 'arm64' | 'x86'
  archLabel: string
  archLabelEn: string
  kind: 'installer' | 'portable'
  kindLabel: string
  kindLabelEn: string
  /** 该安装版是按 tag 从主仓库回源取得的 */
  fromMainRepo?: boolean
}

export interface ReleaseEntry {
  release: GitHubRelease
  assets: AssetMeta[]
  channelKey: string
}

export interface ReleaseSourceData {
  source: ReleaseSource
  releases: GitHubRelease[]
  fallbackReleases: GitHubRelease[] | null
}

interface ParsedReleaseVersion {
  parts: number[]
  channel: string
  sequence: number
  stable: number
}

const ARCH_ORDER: Record<AssetMeta['arch'], number> = {
  x64: 0,
  arm64: 1,
  x86: 2
}

export function formatSize(bytes: number): string {
  if (bytes === undefined || bytes === null) return ''
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

export function formatDate(value: string): string {
  const d = new Date(value)
  return (
    `${d.getFullYear()}-` +
    `${String(d.getMonth() + 1).padStart(2, '0')}-` +
    `${String(d.getDate()).padStart(2, '0')}`
  )
}

export function relativeTime(value: string, isEn = false): string {
  const diff = Date.now() - new Date(value).getTime()
  const day = Math.floor(diff / 86400000)

  if (day <= 0) {
    const hour = Math.floor(diff / 3600000)
    if (hour <= 0) return isEn ? 'just now' : '刚刚'
    return isEn ? `${hour} hour${hour > 1 ? 's' : ''} ago` : `${hour} 小时前`
  }
  if (day < 30) return isEn ? `${day} day${day > 1 ? 's' : ''} ago` : `${day} 天前`
  if (day < 365) {
    const month = Math.floor(day / 30)
    return isEn ? `${month} month${month > 1 ? 's' : ''} ago` : `${month} 个月前`
  }
  const year = Math.floor(day / 365)
  return isEn ? `${year} year${year > 1 ? 's' : ''} ago` : `${year} 年前`
}

function parseReleaseVersion(value: string): ParsedReleaseVersion | null {
  const match = String(value || '')
    .trim()
    .match(/^v?(\d+(?:\.\d+){2,3})(?:-(beta|preview)(\d+))?$/i)
  if (!match) return null

  const parts = match[1].split('.').map((part) => Number(part))
  while (parts.length < 4) parts.push(-1)
  const channel = (match[2] || '').toLowerCase()
  return {
    parts,
    channel,
    sequence: channel ? Number(match[3]) : 0,
    stable: channel ? 0 : 1
  }
}

function compareParsedVersions(left: ParsedReleaseVersion, right: ParsedReleaseVersion): number {
  for (let i = 0; i < 4; i++) {
    if (left.parts[i] !== right.parts[i]) return left.parts[i] < right.parts[i] ? -1 : 1
  }
  if (left.stable !== right.stable) return left.stable - right.stable
  if (!left.channel) return 0
  if (left.sequence !== right.sequence) return left.sequence - right.sequence
  return left.channel.localeCompare(right.channel)
}

export function compareReleases(left: GitHubRelease, right: GitHubRelease): number {
  const a = parseReleaseVersion(left?.tag_name)
  const b = parseReleaseVersion(right?.tag_name)
  const versionCompare =
    a && b
      ? compareParsedVersions(a, b)
      : String(left?.tag_name || '').localeCompare(String(right?.tag_name || ''))
  if (versionCompare !== 0) return -versionCompare
  return new Date(right?.published_at || 0).getTime() - new Date(left?.published_at || 0).getTime()
}

export function getReleaseChannelMarker(release: GitHubRelease): string {
  const match = String(release?.body || '').match(/icc-update-channel:\s*(stable|beta|preview)/i)
  return match ? match[1].toLowerCase() : ''
}

export function releaseMatchesMode(release: GitHubRelease, mode: ReleaseSourceMode): boolean {
  if (!release || release.draft) return false
  const marker = getReleaseChannelMarker(release)
  if (mode === 'preview') return marker === 'preview' || (!marker && !!release.prerelease)
  if (mode === 'stable') return marker === 'stable' || (!marker && !release.prerelease)
  return true
}

/** 解析附件名：版本号 / 架构 / 安装方式 */
function parseAsset(asset: GitHubAsset, repo: Repo): AssetMeta {
  const name = asset.name || asset.browser_download_url.split('/').pop()!
  const versionMatch = name.match(
    /InkCanvasForClass\.CE\.((?:\d+\.)+\d+(?:-(?:beta|preview)\d+)?)/i
  )
  const isInstaller = /\.exe$/i.test(name)
  const isArm64 = /-arm64/i.test(name)
  const isX64 = /-x64/i.test(name)
  const arch: AssetMeta['arch'] = isArm64 ? 'arm64' : isX64 ? 'x64' : 'x86'

  return {
    name,
    size: asset.size,
    url: asset.browser_download_url,
    repo,
    version: versionMatch ? versionMatch[1] : null,
    arch,
    archLabel: arch === 'arm64' ? 'ARM64' : arch === 'x64' ? '64 位' : '32 位',
    archLabelEn: arch === 'arm64' ? 'ARM64' : arch === 'x64' ? '64-bit' : '32-bit',
    kind: isInstaller ? 'installer' : 'portable',
    kindLabel: isInstaller ? '安装版' : '绿色版',
    kindLabelEn: isInstaller ? 'Installer' : 'Portable'
  }
}

function isNoiseAsset(asset: GitHubAsset): boolean {
  const name = asset.name || ''
  return !/\.(zip|exe)$/i.test(name) || /\.sigstore\.json$/i.test(name)
}

function assetNameSpecificity(name: string): number {
  let score = 0
  if (/-(?:net10|net6)\b/i.test(name)) score += 4
  if (/-(?:x64|arm64|x86)\b/i.test(name)) score += 2
  if (/selfcontained/i.test(name)) score += 1
  return score
}

/**
 * 整理某个 release 的附件。
 * community-beta 只发布 zip，安装版按相同 tag 回源主仓库 community。
 */
export function collectAssets(
  release: GitHubRelease,
  source: ReleaseSource,
  fallbackReleases: GitHubRelease[] | null
): AssetMeta[] {
  const list = (release.assets || [])
    .filter((a) => !isNoiseAsset(a))
    .map((a) => parseAsset(a, source.repo))

  const hasInstaller = list.some((a) => a.kind === 'installer')

  if (!hasInstaller && source.installerFallbackRepo && fallbackReleases) {
    const origin = fallbackReleases.find((r) => r.tag_name === release.tag_name)
    if (origin) {
      ;(origin.assets || [])
        .filter((a) => !isNoiseAsset(a) && /\.exe$/i.test(a.name))
        .forEach((a) => {
          const meta = parseAsset(a, source.installerFallbackRepo!)
          meta.fromMainRepo = true
          list.push(meta)
        })
    }
  }

  list.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'installer' ? -1 : 1
    if (a.arch !== b.arch) return ARCH_ORDER[a.arch] - ARCH_ORDER[b.arch]
    const specificity = assetNameSpecificity(b.name) - assetNameSpecificity(a.name)
    if (specificity !== 0) return specificity
    return a.name.localeCompare(b.name)
  })

  const seen = new Set<string>()
  return list.filter((item) => {
    const key = `${item.kind}|${item.arch}|${item.size}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** 合并多个来源、按 tag 去重，并按语义版本倒序 */
export function buildReleaseEntries(sourceResults: ReleaseSourceData[]): ReleaseEntry[] {
  const seenTags = new Set<string>()
  const merged: ReleaseEntry[] = []

  for (const result of sourceResults) {
    for (const release of result.releases) {
      if (!releaseMatchesMode(release, result.source.include)) continue
      if (!release.tag_name || seenTags.has(release.tag_name)) continue
      seenTags.add(release.tag_name)
      merged.push({
        release,
        channelKey: getReleaseChannelMarker(release),
        assets: collectAssets(release, result.source, result.fallbackReleases)
      })
    }
  }

  return merged.sort((a, b) => compareReleases(a.release, b.release))
}
