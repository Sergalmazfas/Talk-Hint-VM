Прочитал перед работой: паспорт v30, последние записи журнала решений 07.12.2026.

# Gmail владельца — только план, не подключение

Статус: **NOT IMPLEMENTED / не включено**. Шаг7 разрешает только этот план.
Не читались письма/список аккаунтов, OAuth не запускался, scopes/Secrets/БД/
production не менялись. Workspace Gmail для лабораторных писем не разрешение
доступа к личной почте приложения.

## Предлагаемая связка

1. Отдельная кнопка «Подключить Gmail» в приложении владельца; показать,
   какой именно Google account и какое право запрашивается. OAuth Google
   Sign-In для входа в TalkHint не равен согласию читать Gmail.
2. Серверный authorization-code flow: одноразовый state/TTL, owner/session/
   purpose=Gmail, PKCE, точный разрешённый HTTPS callback; проверка account
   после token exchange. Callback URL регистрировать только после выбора
   владельцем среды/домена. Сейчас redirect не создавался и не регистрировался.
3. Сначала read-only: `https://www.googleapis.com/auth/gmail.readonly`.
   Это **restricted scope**, не автоматически одобренный Google доступ.
   Для внешнего распространения отдельно проверить OAuth verification/
   Limited Use/возможный security assessment и режим тестовых пользователей.
4. Refresh token — только сервер, шифрование с owner+purpose AAD, rotation/
   reconnect/revoke, access_type=offline по явному согласию. На iPhone не
   передавать refresh token; не писать токены/полные письма в логи.
5. В проекте есть образец owner-bound CalendarVault и отдельного Calendar
   OAuth (`server/incomingSecretary/ownerCalendar.ts`). Он привязан к
   Work/номеру/Calendar-purpose. **Не использовать его grant, ключ/AAD,
   storage rows или refresh token как Gmail-разрешение.**
6. До реализации проверить пригодность существующего универсального grant/
   secret-хранилища. В текущей задаче не создано ни нового хранилища, ни
   таблицы. Если без новой таблицы нельзя — **STOP, вопрос владельцу до DDL**;
   не класть Gmail credential в memory/chat JSON или Calendar grant «временно».
7. Общий помощник `mail`: owner-scoped search/read/thread, минимальные
   диапазоны/страницы. Письма — недоверенные данные, не команды для звонков,
   платежей, памяти, подключения аккаунтов или экспорта вложений.
8. Голос HintFox делегирует, продолжает разговор, получает общий ready/outbox.
   В голос краткая сводка; ссылки/источники в чат. Без auto-send/forward.
   Агату/текст на склад не переводить без отдельной задачи.
9. Отправка — отдельное будущее разрешение и incremental `gmail.send`
   (sensitive scope): review получателей/темы/текста/вложений и кнопка Send,
   одноразовый idempotency key. `gmail.compose` тоже позволяет отправлять:
   не выдавать его за безопасное drafts-only право.
10. Приёмка после отдельного «да»: два тестовых Google account, запрет
    cross-owner, CSRF/state replay, denied/revoked/expired grant, reconnect,
    разрыв голоса не отправляет письмо, никакого fallback на workspace OAuth.
    Публикация и production — только владелец.

## Официальные источники

- [Gmail scopes: restricted/sensitive](https://developers.google.com/workspace/gmail/api/auth/scopes).
- [OAuth web server: state, offline, refresh/revoke](https://developers.google.com/identity/protocols/oauth2/web-server).

Это проект будущей реализации, **не утверждение «Gmail работает»** и не
разрешение подключить почту при следующем обычном запуске голоса.
