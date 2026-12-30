package com.sunaan.youtube

import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URL
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.FutureTask
import org.schabi.newpipe.extractor.NewPipe
import org.schabi.newpipe.extractor.ServiceList
import org.schabi.newpipe.extractor.downloader.Downloader
import org.schabi.newpipe.extractor.downloader.Request
import org.schabi.newpipe.extractor.downloader.Response
import org.schabi.newpipe.extractor.exceptions.ReCaptchaException
import org.schabi.newpipe.extractor.stream.AudioTrackType
import org.schabi.newpipe.extractor.stream.DeliveryMethod

// Songs straight from YouTube to this phone, with no account and no Sunaan server.
// The player reads http://127.0.0.1:<port>/<secret>/<video id>. All the work happens here rather than
// in JavaScript, because the player also has to open the next song while the phone is locked.
object Songs {
  private class Song(val url: String, val type: String, val itag: Int, val freshUntil: Long)

  private const val PIECE = 1024 * 1024L // YouTube slows down long reads, so ask for a bit at a time
  private const val AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0"
  private val found = ConcurrentHashMap<String, FutureTask<Song>>()
  private val threads = Executors.newCachedThreadPool { Thread(it, "sunaan-songs").apply { isDaemon = true } }
  private val secret = UUID.randomUUID().toString()

  // Keeps the phone awake a little longer. Set by the app.
  @Volatile var stayAwake: () -> Unit = {}

  private val base: String by lazy {
    NewPipe.init(Http)
    val server = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
    threads.execute {
      while (true) {
        val s = try { server.accept() } catch (e: IOException) { continue }
        threads.execute { s.use { runCatching { serve(it) } } }
      }
    }
    "http://127.0.0.1:${server.localPort}/$secret/"
  }

  fun url(id: String) = base + id

  fun prepare(ids: List<String>) {
    base
    ids.forEach { threads.execute { busy { runCatching { song(it) } } } }
  }

  private inline fun <T> busy(work: () -> T): T {
    stayAwake()
    try { return work() } finally { stayAwake() }
  }

  // Several readers may want the same song at once: only the first one asks YouTube.
  private fun song(id: String): Song {
    found[id]?.let { if (it.isDone && (runCatching { it.get().freshUntil }.getOrDefault(0) < System.currentTimeMillis())) found.remove(id, it) }
    val mine = FutureTask { find(id) }
    val task = found.putIfAbsent(id, mine) ?: mine.also { it.run() }
    try {
      return task.get()
    } catch (e: ExecutionException) {
      found.remove(id, task)
      throw e.cause ?: e
    }
  }

  private fun find(id: String): Song {
    val x = ServiceList.YouTube.getStreamExtractor("https://www.youtube.com/watch?v=$id")
    x.fetchPage()
    val all = x.audioStreams.filter { it.isUrl && it.deliveryMethod == DeliveryMethod.PROGRESSIVE_HTTP }
    val spoken = all.filter { it.audioTrackType == null || it.audioTrackType == AudioTrackType.ORIGINAL }.ifEmpty { all }
    val best = spoken.maxByOrNull { (if (it.format?.suffix == "m4a") 1_000_000 else 0) + it.averageBitrate }
      ?: throw IOException("YouTube gave no audio for this song")
    val expires = Regex("[?&]expire=(\\d+)").find(best.content)?.groupValues?.get(1)?.toLong()?.times(1000)
    return Song(
      best.content,
      best.format?.mimeType ?: "audio/mp4",
      best.itag,
      (expires ?: (System.currentTimeMillis() + 3_600_000)) - 300_000,
    )
  }

  // One piece from YouTube. A refused link is normal after moving between Wi-Fi and mobile data: get a new one.
  private fun piece(id: String, itag: Int?, from: Long, to: Long): Pair<Song, HttpURLConnection> {
    var last: IOException? = null
    repeat(3) { attempt ->
      if (attempt > 0) Thread.sleep(700L * attempt)
      val s = song(id)
      if (itag != null && s.itag != itag) throw IOException("The song changed format")
      try {
        val c = URL(s.url).openConnection() as HttpURLConnection
        c.connectTimeout = 10_000
        c.readTimeout = 15_000
        c.setRequestProperty("User-Agent", AGENT)
        c.setRequestProperty("Accept-Encoding", "identity")
        c.setRequestProperty("Range", "bytes=$from-$to")
        val code = c.responseCode
        if (code == 206 || code == 416) return s to c
        c.disconnect()
        last = IOException("YouTube answered $code")
        found.remove(id)
      } catch (e: IOException) {
        last = e
      }
    }
    throw last ?: IOException("No answer from YouTube")
  }

  private fun line(input: InputStream): String {
    val b = StringBuilder()
    while (b.length < 8192) {
      val c = input.read()
      if (c < 0 || c == '\n'.code) break
      if (c != '\r'.code) b.append(c.toChar())
    }
    return b.toString()
  }

  private fun serve(s: Socket) {
    s.soTimeout = 10_000
    val input = s.getInputStream().buffered()
    val out = s.getOutputStream()
    val (method, path) = line(input).split(' ').let { (it.getOrNull(0) ?: "") to (it.getOrNull(1) ?: "") }
    var range: String? = null
    while (true) {
      val h = line(input)
      if (h.isEmpty()) break
      if (h.startsWith("range:", true)) range = h.substringAfter('=').trim()
    }
    fun head(status: String, headers: String) =
      out.write("HTTP/1.1 $status\r\n${headers}Connection: close\r\n\r\n".toByteArray())

    val id = path.removePrefix("/$secret/")
    if (id == path || !Regex("[\\w-]{11}").matches(id)) return head("404 Not Found", "Content-Length: 0\r\n")
    val from = range?.substringBefore('-')?.toLongOrNull() ?: 0L
    val end = range?.substringAfter('-', "")?.toLongOrNull()

    // The first piece also tells how long the whole song is.
    var (song, c) = try {
      busy { piece(id, null, from, minOf(end ?: Long.MAX_VALUE, from + PIECE - 1)) }
    } catch (e: Exception) {
      val why = (e.message ?: e.javaClass.simpleName).toByteArray()
      head("502 Bad Gateway", "Content-Type: text/plain; charset=utf-8\r\nContent-Length: ${why.size}\r\n")
      return out.write(why)
    }
    try {
      val size = c.getHeaderField("Content-Range")?.substringAfter('/')?.toLongOrNull()
      if (c.responseCode == 416 || size == null) return head("416 Range Not Satisfiable", "Content-Range: bytes */${size ?: 0}\r\nContent-Length: 0\r\n")
      val last = minOf(end ?: Long.MAX_VALUE, size - 1)
      val common = "Content-Type: ${song.type}\r\nAccept-Ranges: bytes\r\nContent-Length: ${last - from + 1}\r\n"
      if (range == null) head("200 OK", common) else head("206 Partial Content", "${common}Content-Range: bytes $from-$last/$size\r\n")
      if (method == "HEAD") return

      s.soTimeout = 0
      val buf = ByteArray(32 * 1024)
      var at = from
      var failures = 0
      while (at <= last) {
        val before = at
        val broken = try {
          c.inputStream.use { body ->
            while (at <= last) {
              val n = body.read(buf)
              if (n < 0) break
              try { out.write(buf, 0, n) } catch (e: IOException) { return } // the player closed it
              at += n
            }
          }
          false
        } catch (e: IOException) {
          true // the signal dropped: pick up from the same byte
        }
        failures = if (at > before) 0 else failures + 1
        if (failures > 3) return
        if (at <= last) {
          if (broken) Thread.sleep(500)
          c = busy { piece(id, song.itag, at, minOf(last, at + PIECE - 1)) }.second
        }
      }
    } finally {
      c.disconnect()
    }
  }

  private object Http : Downloader() {
    override fun execute(request: Request): Response {
      val c = URL(request.url()).openConnection() as HttpURLConnection
      try {
        c.requestMethod = request.httpMethod()
        c.connectTimeout = 15_000
        c.readTimeout = 20_000
        c.setRequestProperty("User-Agent", AGENT)
        request.headers().forEach { (k, values) ->
          c.setRequestProperty(k, values.firstOrNull())
          values.drop(1).forEach { c.addRequestProperty(k, it) }
        }
        request.dataToSend()?.let {
          c.doOutput = true
          c.outputStream.use { o -> o.write(it) }
        }
        val code = c.responseCode
        if (code == 429) throw ReCaptchaException("YouTube wants a check from this network", request.url())
        val body = (if (code >= 400) c.errorStream else c.inputStream)?.use { it.readBytes().toString(Charsets.UTF_8) }
        return Response(code, c.responseMessage ?: "", c.headerFields.filterKeys { it != null }, body ?: "", c.url.toString())
      } finally {
        c.disconnect()
      }
    }
  }
}
