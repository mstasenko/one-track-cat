import { Mesh } from './mesh'
import { sculpt } from './character'
import type { AvatarPose, CatProfile } from './types'

export type PreparedMesh = Pick<Mesh, 'vertices' | 'indices' | 'n' | 'count' | 'frame' | 'fur' | 'opaque' | 'occluders' | 'lights'> & {
  staticDeskSplit?: number
}
export type SculptRequest = { pose: Partial<AvatarPose> } & (
  { cat: CatProfile; detail: number; skipStaticDesk?: boolean } | { vertices: ArrayBuffer; indices: ArrayBuffer }
)

const mesh = new Mesh()
let cat: CatProfile | undefined

self.onmessage = ({ data }: MessageEvent<SculptRequest>): void => {
  if ('cat' in data) {
    cat = data.cat
    mesh.detail = data.detail
    mesh.skipStaticDesk = Boolean(data.skipStaticDesk)
  } else {
    // The visible prefix varies with blinks, mouth opening and guard-hair culling.
    mesh.vertices = new Float32Array(data.vertices)
    mesh.indices = new Uint32Array(data.indices)
  }
  if (!cat) throw new Error('Missing avatar worker profile')
  const { vertices, indices, n, count, frame, fur, opaque, occluders, lights, staticDeskSplit } = sculpt(mesh, cat, data.pose)
  if (n * 16 > vertices.length || count > indices.length) throw new Error('Avatar mesh overflow')
  const result: PreparedMesh = {
    vertices: vertices.subarray(0, n * 16), indices: indices.subarray(0, count),
    n, count, frame, fur, opaque, occluders, lights,
    ...(staticDeskSplit !== undefined ? { staticDeskSplit } : {})
  }
  self.postMessage(result, { transfer: [vertices.buffer, indices.buffer, frame.buffer] })
}
