// react-native-udp -> node:dgram.
import dgram from 'node:dgram'

function createSocket(options: { type: 'udp4'; reusePort?: boolean }): dgram.Socket {
  return dgram.createSocket({ type: options.type, reuseAddr: true })
}

export default { createSocket }
