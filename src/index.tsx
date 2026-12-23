import { Hono } from 'hono'
import { html } from 'hono/html'

const app = new Hono()

app.get('/', (c) =>
  c.html(html`<!DOCTYPE html>${
    <html lang="ja">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>JISOU・JISSEN Qiita記事リーダー</title>
      </head>
      <body>
        <main>
          <h1>JISOU・JISSEN Qiita記事リーダー</h1>
        </main>
      </body>
    </html>
  }`),
)

export default app
