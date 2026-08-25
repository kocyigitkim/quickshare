// react-native-tcp-socket'in Node üzerindeki karşılığı.
// Kütüphanenin API'si zaten Node'un net modülüne göre tasarlandığı için
// shim neredeyse geçirgen; tek fark listen({port}) / createConnection({port,host})
// imzalarının nesne alması ve 'data' olaylarının Buffer vermesi.

import net from 'node:net'

export type Socket = net.Socket
export type Server = net.Server

function createConnection(options: { port: number; host: string }, cb?: () => void): net.Socket {
  return net.createConnection({ port: options.port, host: options.host }, cb)
}

function createServer(connectionListener: (socket: net.Socket) => void): net.Server {
  const server = net.createServer(connectionListener)
  const originalListen = server.listen.bind(server)
  // RN sürümü listen({ port }, cb) alır; Node de nesne kabul eder ama
  // host verilmediğinde IPv6'ya bağlanabiliyor — testlerde 0.0.0.0'a sabitle.
  ;(server as unknown as { listen: (opts: { port: number }, cb?: () => void) => net.Server }).listen = (opts, cb) =>
    originalListen({ port: opts.port, host: '0.0.0.0' }, cb)
  return server
}

export default { createConnection, createServer }
