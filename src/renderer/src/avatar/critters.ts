import { gingerbreadCat } from './pets/gingerbread-cat'
import { bat } from './pets/bat'
import { snowGlobe } from './pets/snow-globe'
import { littleGhost } from './pets/little-ghost'
import type { ItemDrawers } from './types'
import { jackOLantern } from './pets/jack-o-lantern'
import { cubeSwarm } from './pets/cube-swarm'
import { lightKoi } from './pets/light-koi'
import { balloon } from './pets/balloon'
import { soapBubbles } from './pets/soap-bubbles'
import { goldfishBag } from './pets/goldfish-bag'
import { windupMouse } from './pets/windup-mouse'
import { vendingCube } from './pets/vending-cube'
import { magnetBot } from './pets/magnet-bot'
import { bookMoth } from './pets/book-moth'
import { paperCrane } from './pets/paper-crane'
import { kiteDrone } from './pets/kite-drone'
import { umbrellaBot } from './pets/umbrella-bot'
import { alleyMoth } from './pets/alley-moth'
import { pigeon } from './pets/pigeon'
import { starMotes } from './pets/star-motes'
import { candleStub } from './pets/candle-stub'
import { sparrow } from './pets/sparrow'
import { jellyfish } from './pets/jellyfish'
import { fireflyTrio } from './pets/firefly-trio'
import { rainCloud } from './pets/rain-cloud'

// Small companions at the floating anchor (see sidekicks.ts), each drawn in its own file under pets/.

export const critterItems = {
  'christmas-gingerbread-cat': { draw: gingerbreadCat },
  'halloween-bat': { draw: bat },
  'christmas-snow-globe': { draw: snowGlobe },
  'halloween-little-ghost': { draw: littleGhost },
  'alley-sparrow': { draw: sparrow },
  'alley-moth': { draw: alleyMoth },
  'alley-firefly-trio': { draw: fireflyTrio },
  'alley-balloon': { draw: balloon },
  'alley-soap-bubbles': { draw: soapBubbles },
  'alley-rain-cloud': { draw: rainCloud },
  'neon-jellyfish': { draw: jellyfish },
  'neon-cube-swarm': { draw: cubeSwarm },
  'school-star-motes': { draw: starMotes },
  'school-candle-stub': { draw: candleStub },
  'alley-messenger-pigeon': { draw: pigeon },
  'alley-windup-mouse': { draw: windupMouse },
  'alley-goldfish-bag': { glass: true, draw: goldfishBag },
  'neon-light-koi': { draw: lightKoi },
  'neon-magnet-bot': { draw: magnetBot },
  'neon-vending-cube': { draw: vendingCube },
  'neon-kite-drone': { draw: kiteDrone },
  'neon-umbrella-bot': { draw: umbrellaBot },
  'school-book-moth': { draw: bookMoth },
  'school-paper-crane': { draw: paperCrane },
  'school-jack-o-lantern': { draw: jackOLantern }
} satisfies ItemDrawers
