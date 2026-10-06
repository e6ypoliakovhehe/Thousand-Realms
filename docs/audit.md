# Аудит проекта — 2026-10-06

Полный обзор кода на коммите `78184d2`: что в порядке, что сломано, где нужен рефакторинг и в
каком порядке его вести. Ничего в коде этим аудитом не менялось. Ссылки `файл:строка` — на
состояние этого коммита; после правок номера строк поплывут, имена функций останутся.

## 1. Итог в двух словах

Проект здоров: `npm run check` зелёный (729 тестов, ~27 с), в `shared/src` нет ни `Date.now`, ни
`Math.random`, нет `any`/`ts-ignore`, нет мёртвых файлов, текстового дублирования мало. Главная
проблема — не грязь, а **масштаб четырёх замыканий**: почти вся логика сервера и карты живёт в
функциях по 900–2700 строк, которые делят десятки `let`-переменных. Из-за этого каждый новый срез
дописывается внутрь них, шаблоны копируются (13 одинаковых городских действий, 6 одинаковых
отправок войска, 10 одинаковых блоков «отправить марш» на карте), а ошибки вроде пропусков в
живом канале не ловятся тестами.

| Что | Строк | Из них в одной функции |
| --- | ---: | ---: |
| `server/src/game.ts` | 3176 | `createGame` — 2703 |
| `server/src/store/store.ts` | 2338 | `openStore` — 1340 |
| `client/src/screens/map.ts` | 1693 | `createMapScreen` — 1528 |
| `server/src/app.ts` | 1110 | `createApp` — 876 (роутинг `handle` — 680) |
| `client/src/screens/alliance.ts` | 850 | `createAllianceScreen` — 746 |
| `client/src/screens/city.ts` | 778 | `createCityScreen` — 632 |
| `client/src/hud.ts` | 694 | `createHud` — 552 |

Весь код: shared 16,4 тыс. строк, server 27,0 тыс., client 14,0 тыс., tools 3,5 тыс.; тестов
19,2 тыс. строк на 42,0 тыс. строк кода.

## 2. Что в порядке (не трогать ради «красоты»)

- **Детерминизм и чистота shared.** Мутаций входа нет; `delete` только на локальных копиях;
  единственные функции с побочным эффектом — строители битсета тумана (намеренно).
- **Правило «без `await` между чтением и записью»** соблюдено: в `game.ts` и `alliances.ts` нет
  ни одного `await`.
- **Граница HTTP.** Тело ≤ 64 КБ, сессия — HMAC с `timingSafeEqual`, admin-ключ сравнивается за
  постоянное время, initData проверяется по спецификации, CORS-заголовков нет (чужой origin
  ответов не читает), стеки клиенту не уходят. Платежи: заказ пишется до вызова Telegram, сумма
  сверяется, идемпотентность по `charge_id`, зачисление в транзакции.
- **Токен бота** не попадает в журнал: ошибки `fetch` глотаются осознанно во всех пяти местах.
- **Миграции** — чистый SQL, отпечатки проверяются, индексы под основные `WHERE` есть.
- **Бой** везде строится через `armyGroups`/`garrisonGroups` (одно исключение — п. 3.6).
- **Тайны города.** В `CityState` и `protocol.ts` нет номеров и войск других игроков.
- **CSS:** все 325 классов используются; **tsconfig** строгий; `docs/design.md` и
  `docs/balance.md` совпадают с `balance.json` (проверено по 12 числам и полным diff отчёта).
- **Инструменты** (`tools/load`, `tools/economy`) считают теми же функциями из shared, своих
  копий формул нет.

## 3. Найденные ошибки и нарушения правил

Это не рефакторинг, а исправления; их стоит сделать до него, отдельными маленькими срезами.

### 3.1. Пропуски в живом канале (Р-091) — игрок видит изменение только при страховочном взгляде

`server/src/live/watch.ts` не оборачивает методы, которые меняют видимое игроком:

| Метод | Что меняет | Кому нужен сигнал |
| --- | --- | --- |
| `alliances.addFlag` / `removeFlag` (`allianceStore.ts:523, 532`, зовут `alliances.ts:650, 664`) | знамя на карте и в `AllianceView.flags`; земля альянса открывает туман | `tile(x,y)`, `fog` союзников |
| `alliances.addTrophies` / `setCenter` (`allianceStore.ts:381, 384`; трофеи — из боя с боссом в `processDue`) | казна и центр на экране альянса | `alliance(id)` |
| `recordStarPayment` / `refundStarPayment` (`store.ts:1746, ~1800`) | кристаллы приходят вебхуком бота, внутренний `store.changeCrystals` идёт мимо обёртки | `city(playerId)` |
| `alliances.remove`, `alliances.ban` (`allianceStore.ts:390, 428`) | распад альянса стирает знамёна и форты | клетки карты, участники |
| `store.deleteReport`, `store.setEventPoints`, `lockName`, `deleteChatMessage`, `markFriendsRewarded`, `setPlayerLang` | почта, таблица мероприятия, имя над замком, чат | соответствующие виды |

Тестов на это нет — поэтому и не замечено. Сюда же: `hub.ts:180–191` `forget` удаляет `timed`
игрока, когда **он** отключается, хотя моменты (конец апгрейда, щита) смотрят соседи; и
`membersOf` (`main.ts:51`) делает JOIN на каждый `flush` чата. Админский CLI (`tools/admin.ts`)
открывает базу отдельным процессом — его записи до канала не доходят в принципе; это стоит
записать как известное ограничение в CLAUDE.md.

### 3.2. Надёжность процесса (`server/src/main.ts`)

- `live.tick()` (`main.ts:336`) стоит **вне** `try` тикера; обработчиков `uncaughtException` /
  `unhandledRejection` нет нигде — исключение там роняет сервер без алерта владельцу.
- При остановке `store.close()` (`:407`) зовётся **раньше** `notifier.idle()` (`:409`): очередь бота
  лежит в базе, поэтому «момент на отправку» достаётся закрытому хранилищу; сообщение уйдёт после
  рестарта, возможно дублем. Порядок надо поменять.
- `watchCheats`/`backup` берут `Date.now()` (`:364, 377, 379`) вместо `now`.
- `ownerAlerts.lastTold` (`ownerAlerts.ts:418`) не чистится, ключи `anticheat:${at}` и `pay:${text}`
  уникальны — медленный рост.

### 3.3. Неделя астрологов не доходит до альянсов (ловушка Р-073)

`createAllianceActions({ balance, … })` (`game.ts:2101`) передаёт **значение** таблиц на момент
старта, и `alliances.ts:126` его замораживает. Все `advance(record.city, balance, at)` в
`alliances.ts` идут по базовым таблицам. Сегодня эффекта нет (`applyWeek` не трогает то, что читает
`advance`), но любой новый эффект недели альянсы не увидят. Лечение: передавать `balance` геттером.

### 3.4. Клиент

- `client/src/main.ts:125` берёт `/api/map/meta` сырым `fetch`, минуя `api.ts`: без сети летит
  `TypeError`, а не `ApiError('network')`, и сплэш (`main.ts:321–334`) показывает общий текст **без
  кнопки «Повторить»** и без автоповтора по `online`. Та же обходная дорога у `chunkSource.ts:16`
  теряет проверку `x-release`.
- `hud.ts:624` (500 мс) и `chatSheet.ts:294` (1 с) тикают при скрытой странице; `store.poll`
  проверяет `visibilityState`, а они нет.
- Чат альянса грузится двумя независимыми циклами: `screens/alliance.ts:377 loadChat` и
  `chatSheet.ts:130` — два опроса, две копии сообщений.
- `week.ts:17` мутирует общий `balance` через `Object.assign`.

### 3.5. Деплой и окружение

- `.env.example` не содержит `SMTP_*` и `MAIL_FROM`, хотя `notify/mail.ts:52–58` их читает, а
  `docs/deploy.md` описывает.
- `deploy/update.sh` проверяет живость по `http://127.0.0.1:3000` — `PORT` из `.env` не учитывается.
- CI проверяет `bash -n` только для `install.sh` и `update.sh`; `restore.sh` — нет.

### 3.6. Решения владельца (поведение, не рефакторинг)

Эти расхождения нельзя чинить молча — нужна запись в `docs/decisions.md`:

1. **Защитники форта бьются без исследований и героев** (`forts.ts:122` — `troopGroups`, против
   `garrisonGroups(... armyBoost)` у замка в `siege.ts:366`); комментарий оговаривает стены и героев,
   но не исследования.
2. **Разведчик не снимает щит** (`sendScout`, `game.ts:2529–2559`), но `shieldBlock`
   (`game.ts:2010`) считает идущего разведчика «войском вне дома». В `design.md` про это ничего.
3. **Помощь альянса знает только первую очередь** (`alliance.ts:117 orderOf`) — доп. очереди Р-119
   помощи не получают. Решение или пробел?
4. **Округление процентов** — три разных способа применить бонус к табличному числу (`march.ts:128`
   десятитысячные доли; `troops.ts:60`/`hospital.ts:17` через `Math.round(b*100)`; `city.ts:~243`
   float). Сведение к одному меняет цифры на единицы — это баланс.
5. Отчёты раскрывают уровни и снаряжение героев противника (`AttackReport.defenderHeroes`,
   `ScoutReport.heroes`) — осознанно, но нигде не записано.
6. `docs/decisions.md`: пропущены Р-097 и Р-098; Р-034 стоит после Р-060 (правлена задним числом
   коммитом `fcf76e1`); записи от 6 октября лежат под заголовком `2026-10-05`.

## 4. Зоны рефакторинга

Ранжировано по соотношению выгода/риск. Размер: S — до половины дня, M — день-два, L — несколько
срезов. Каждый шаг внутри зоны оставляет `npm run check` зелёным.

### Ярус A — делать первым: дёшево, снимает риск, открывает дорогу остальному

**A1. Закрыть пропуски `watch.ts` (п. 3.1) с тестом-рекордером на каждый метод — S.**
Не зависит ни от чего, выгода игрокам немедленная. Заодно `timed` в `hub.forget` и лёгкий
`membersOf` без JOIN.

**A2. Общий тестовый мир `server/src/testWorld.ts` — M.**
`function world(` объявлена в **21** тест-файле, `clearSky(openStore(':memory:'))` — в 12,
`equip()` побайтно в 8, `ok<T>()` в 7, `to(w, time)` в 3; блок настройки до первого `test(` —
≈815 строк суммарно, из них ≈250–300 вербатим. Один помощник `world({players, allies, buildings,
troops, notify})` + `equip`, `ok`, `to`. Без него каждый следующий рефакторинг будет править тесты в
двадцати местах. Сюда же: тест миграции базы на ~350 строк (`game.test.ts:1387–1740`) переехать в
`store/migrations.test.ts`; `app.test.ts` и `live.test.ts` делят одни `store/game/app/clock` на
все тесты файла — порядок значим; `live.test.ts:147` ждёт реальные 400 мс.

**A3. Чистые функции в shared вместо копий на сервере — M.**
Низкий риск, растёт покрытие без базы:
- `baseMarch(input, kind)` + экспорт `turnHome`, `standStill`, `leaveAt` в `march.ts`: сейчас
  8 почти одинаковых литералов марша (`march.ts:251`, `forage.ts:331`, `hunt.ts:77`, `siege.ts:158,
  452`, `reinforce.ts:456`, `rally.ts:201, 243`), `turnHome` дословно в `hunt.ts:157` и
  `siege.ts:299`, `arriveAtRally ≡ arriveAsReinforcement`, `leaveRally ≡ leaveCastle`.
- `unload(city, march)` — разгрузка марша в город трижды в `game.ts` (`847–859`, `1662–1680`,
  `1718–1731`) с случайными различиями.
- `lostOf(before, after)` в `troops.ts` — тот же цикл в `siege.ts:304`, `hunt.ts:188`, `rally.ts:259`,
  `game.ts:1511`.
- `apportion(total, weights)` — дележ по наибольшим остаткам трижды: `rally.ts:373 shareBy`,
  `reinforce.ts:516 shareSurvivors`, `hospital.ts:338 splitLosses`.
- `canAfford`/`subBag` рядом с `addBag` в `city.ts`: проверка цены в 6 файлах, списание в 6.
- `byLevel(table, level)` в `balance/`: `march.ts:118 ≡ troops.ts:14` + 8 inline-мест.
- `applyLand(balance, march, flags, allianceId)` из `overLand` (`game.ts:1634–1660`).
- `shared/src/time.ts` с `SEC/MIN/HOUR/DAY_MS`: час записан тремя способами (`MS_PER_HOUR`,
  `3_600_000`, `3600_000`), `* 1000` — в 11 местах.

### Ярус B — крупные разрезы

**B1. `server/src/game.ts` — L (по шагам).**
Образец контекста уже есть: `AllianceContext` (`alliances.ts:36–60`) получает `store, act, seen,
saveCity, tell, partWays, canSee, fortFlags`. Тот же приём для остальных модулей, **`balance` —
геттером** (п. 3.3). Порядок:
1. `sendArmy`-помощник: `pickTroops(view, troops, heroId)` → `{army, left, hero} | {reason}`,
   `targetCastle(x, y)`, `dispatch(playerId, city, plan, view)` (saveCity + insertMarch +
   marchView). Убирает 6 копий по ~15 строк (`sendHunt 2440`, `sendAttack 2490`, `sendReinforce
   2602`, `callRally 2719`, `joinRally 2768`, `sendForage 2910`) и выравнивает три стиля ответа
   (`toMarchView` без `targetName` у охоты, ручной `targetName` у атаки/разведки, `marchView`
   у остальных). Заодно `requirePlayer` вместо 11 `throw new GameError('unknown_player')`.
2. `cityAction(rule)` — фабрика для 13 дословно одинаковых действий (`upgrade`… `claimLogin`) и
   6 магазинных; помнить, что код кристаллов требует отдельного ревью.
3. `server/src/calendar.ts`: `prepareWeeks … weekView`, `plague`, `endEvent`, `eachCity`
   (`game.ts:1734–1877`) — почти не пересекается с маршами.
4. `server/src/views.ts`: `loadView`, `marchView`, `rallyView`, `mapState`, `mapMarches`,
   `rankings`. `loadView` сейчас **пишет** город внутри GET (`game.ts:2021`), из-за чего `tell`
   уходит в `outbox` до следующего `processDue` — запись вынести в явный шаг.
5. `server/src/settle/`: события маршей (`810–1133`) и сборы (`1135–1632`) — последним, когда
   контекст и чистые функции A3 уже есть. Здесь три копии раздела сбора (`1319–1366`, `1431–1465`,
   `1524–1561`), три копии отсева участников, пять копий «после боя» (`admitWounded →
   heroAfterBattle → saveCity`). `processDue` остаётся оркестратором.
6. `alliances.ts`: `heldForts` дублирует `fortPctOf/fortFlags` из game; три разных проверки клетки
   (`isTile` без верхней границы, `inBounds`, `canSee`).

**B2. `server/src/app.ts` — L (по шагам M).**
Роутинг — цепочка `if (method && path)` на 680 строк для ≈92 ручек; код → статус считается тремя
механизмами (`ACCOUNT_STATUS`, `BAD_INPUT` в 6 ручках, тернарии `reason === 'x' ? 400 : 409` в 17
ручках, `startsWith('bad_')` для альянса). Шаги: (a) `statusOf(reason)` + `refuse(outcome)`;
(b) `cityAction(fn)` для 29 ручек с `CityResponse`, `takeOrThrow(limiter)` вместо 8 копий,
`accountRefusal()` вместо 5; (c) таблица `Map<'METHOD /path', {auth, handler}>`; (d) файлы
`http/routes/{auth,account,map,city,shop,social}.ts`. Тесты — чёрный ящик по HTTP, не меняются.
Реалистично −250…300 строк. После этого — табличный тест «каждый POST без сессии → 401, с
не-объектом → 400» и по одному happy-path на 20 ручек, которых HTTP-тесты сейчас не трогают
(`daily/*`, `event/*`, `feat/claim`, `items/*`, `map/fog`, `march/explore|forage`, `rallies`,
`rally/*`, `rankings`, `shop/vip`, альянсовые `withdraw|kick|rank|transfer|…`).

**B3. `server/src/store/store.ts` — L (механически, безопасно).**
Подхранилища (`allianceStore` и др.) уже показывают образец: `createX(db)` + `X_SCHEMA` + `ERASE_X`.
Разрезать по таблицам: марши (самодостаточны, есть тест rtree) → карта (точки, чудовища, боссы,
форты) → календарь → кристаллы/Stars (с независимым ревью) → владелец/модерация → приглашения;
города и `transaction` остаются. `MIGRATIONS` — в `migrations.ts` (отпечатки не меняются). До
разреза — общие помощники, чтобы не тащить дубли: типизированные `get<T>/all<T>` (86 кастов
`as Row`), `nullable` везде (13 ручных `x === null ? null : Number(x)`), `cityColumns(city, now)`
(вычисляемые колонки повторены в `createPlayerWithCity 1510` и `saveCity 1547`), `marchColumns`
(`insertMarch 1912` и `updateMarch 1934`), **одно определение «уровень замка сейчас»** (`castlesIn`
и `invitedFriends` считают `CASE castle_next_at <= now`, а `rankingCities`, `listPlayers`,
`alliances.members`, `statsStore.castles`, `sleepCandidates` читают сырой `castle_level`).
Транзакции внутри методов, которые делают несколько записей (`saveCity` + вехи, `insertMarch`,
`alliances.remove` — 7 DELETE, `addMessage`, `accounts.addPushSub`, `inviteCode`);
`statsStore.addPlaytime` открывает свою `BEGIN IMMEDIATE` (`statsStore.ts:80`) и упадёт внутри
общей транзакции.

**B4. Клиент — L в сумме, по частям M/S.**
1. `screens/map.ts`: вынести чистые `describeCastle/describeMonster/describeNode(view, balance,
   now, …) → {lines, action}` (блок замка `1223–1370` — 147 строк, узла `506–660` — 155) с тестами;
   `sendMarch(call, okText, x, y)` вместо 10 одинаковых блоков `.then/.catch/.finally`; объект
   `panelState` вместо шести разделяемых `let`; загрузчики `fogFeed/othersFeed/scoutsFeed`; DOM
   панели — в `mapPanel.ts`; ввод и цикл кадра остаются.
2. Слой «действие → ошибка → тост»: 5 копий `showToast` со своим таймером (`city.ts:190`,
   `research.ts:132`, `army.ts:196`, `alliance.ts:247`, `chatSheet.ts:102`); 14 таблиц ошибок, 30
   ключей дублируются (`network` ×7, `rate_limited` ×6, `not_in_alliance` ×6); маппинг
   `error instanceof ApiError ? error.code : 'network'` — 21 раз; 4 обёртки `act()` с busy-флагом.
   Нужны `toast.ts`, `errors.ts` (общая таблица + переопределения экрана), `runAction(...)`.
3. Компонент листа `sheet.ts`: открытие/закрытие через `hidden` + `onOpen` реализовано 10 раз;
   `hud.ts:334–345` перечисляет 8 листов руками дважды (`closeSheets` и `anyOpen`); 5 разных
   механизмов подтверждения действия.
4. `dom.ts`: `button(cls, text, onClick)` (112 `el('button')`, за 91 из них `.type = 'button'`),
   `progress()`, `countdown(ms)` (28 раз `formatDuration(Math.max(0, …))`), `tabs(...)` (4 места
   с классом `research-tabs`), общие `shop-title → sheet-title`.
5. `api.ts`: `cityPost(path, body)` для 30 однострочников и `get<T>` для 15; провести `meta` и
   `chunkSource` через `send` (п. 3.4).
6. `render/shapes.ts`: `poly`/`disc` побайтно одинаковы в `sprites.ts:116` и `citySprites.ts:33`,
   `drawTower ≡ tower`; 31 литеральный цвет в `mapRenderer.ts` вне палитры.
7. Единственный источник чата (`chatSheet.ts`), убрать копию из `screens/alliance.ts`.

### Ярус C — гигиена и мелочи

- **`notify/`**: пять реализаций «POST на `api.telegram.org/bot<token>/<method>`»
  (`payments.ts:240`, `bot.ts:112`, `telegram.ts:141`, `ownerAlerts.ts:440`, `admin.ts:212`) +
  7 обёрток `fetch` с таймаутом в `main.ts` → один `telegramApi.ts`; каркас очереди
  (`lastSent/minGap/maxQueue/run/report`) скопирован между `telegram.ts:103–221` и
  `webpush.ts:381–469` → `queue.ts`. `SOLDIERS` объявлен 8 раз (сервер и клиент), `lootText ≈
  bagText`, `RESOURCE_NAMES` в `messages.ts` вместо имён из таблиц.
- **`main.ts` похудеть**: VAPID → `webpush.ts`, политика первого бэкапа → `backup.ts`,
  `errorText` (5 копий `error instanceof Error ? error.message : String(error)`) → `errors.ts`,
  `dashboardFor` (дубль с `upgradeCheck.ts:299`) → `stats.ts`.
- **`protocol.ts`**: пять юнионов ошибок повторяют `'bad_army'|'no_troops'|'march_size'|
  'no_free_march'`; `PublicMarch.kind` перечислен руками вместо `Exclude<MarchKind,'scout'>`;
  `PublicMarch ≡ fog.ts MarchLine`; `PlagueReport`/`EventReport`/feedback-типы — не на месте;
  8 типов ошибок (`UpgradeError`, `DemolishError`, …) никто не импортирует.
- **`balance/validate.ts`**: монотонность написана inline ~17 раз, `Array.isArray && length` ~15,
  процент 5 раз → `asList`, `asPct`, `monotonic`, `onlyKeys` (неизвестные ключи таблицы сейчас
  проходят молча); `CALM_WEEK` экспортируется из валидатора и импортируется правилом `weeks.ts`;
  завести `validate.test.ts`, собрав разрозненные `assert.throws` из 11 файлов.
- **`CityState`**: 39 необязательных полей (читаются с запасным везде — хорошо); `heroes`
  описан inline вместо `HeroState` (который при этом никто не импортирует); тип `CityCounters`
  для 12 плоских счётчиков. Группировать поля нельзя без миграции — только типизировать.
- **`bonus.ts`**: мимо него считаются стена (`siege.ts:88 wallBonusAt`), своя земля
  (`territory.ts:200`), `forts.ts:75 holdPct` (половина бонуса фортов), VIP-перки читаются
  напрямую (`troops.ts:53`, `vip.ts:86, 259`, `power.ts:88`). Либо перенести, либо записать
  в правила, что `vip.ts` — второе место.
- **Производительность на вырост** (сейчас не болит, при тысячах игроков — да):
  `fogOf` (`game.ts:557–574`) — N+1 на каждый взгляд на карту: `fogRows` по одному SELECT на
  участника + `marchesOf` на каждого; альянс в 100 человек = 200+ запросов на запрос карты;
  `rankingCities` парсит JSON **всех** городов раз в 5 минут → колонка `power` в `cities`;
  `cityMilestonesOf` — до 5 `INSERT OR IGNORE` на каждом `saveCity`; индексы `crystal_ledger(at)`,
  `crystal_ledger(player_id, reason, at)`, partial `marches WHERE troops IS NOT NULL`;
  `processDue` делает 3 запроса на событие; `watch.marchChanged` — до 3 лишних SELECT на запись
  марша (на чуме × число маршей).
- **i18n-тест**: `TEXT_FOLDERS` не включает `server/src/game.ts` (13 `t`), `store.ts` (9),
  `admin.ts`, `accounts.ts`, `live/hub.ts` — ключи сейчас в словаре есть, но пропажу тест не
  поймает; `STATIC_TEXTS` в `lang.ts:102–125` дублирует тексты `index.html` без проверки.
- **Мёртвые экспорты**: функции, которые зовут только тесты (`fog.revealPath`, `fog.seenCount`,
  `events.placeHours`, `siege.wallDefenseBonus`, `vip.vipPointsForCrystals`), и ~40 лишних
  `export` у внутренних помощников (`heroes.ts`, `items.ts`, `anticheat.ts`, `admin.ts`,
  `stats.ts`, `feedback.ts`…).
- **`tools/admin.ts`**: один `main` на 320 строк с 34 ветками `if (command === …)` → таблица
  команд `{name, usage, run}`.
- **CSS**: 13 литеральных цветов вне `:root` (`.rally-*` копируют `--hud-*` числами,
  `#screen-city` = `GRASS.outskirts`), 7 дублей селекторов вне `@media`.
- **Тесты клиента**: не покрыты чистые `reportText.ts` (362 строки), `itemText.ts`, `heroText.ts`,
  `lang.ts`, `store.ts` (опрос, backoff, порядок ответов), `questsWaiting`, `cardsOf` в hud.
- **Тесты сервера**: `markShared`, `shopOpened` — ни одного теста ни на каком уровне;
  `demolish`, `claimFeat` — только через HTTP/чистые функции; тонкие `boss.test.ts` (3),
  `reinforce.test.ts` (3), `invites.test.ts` (3). Подхранилища `allianceStore`, `accountStore`,
  `statsStore` — только косвенно (14 из 43 и 7 из 27 методов).
- **CI**: `--no-warnings=ExperimentalWarning` в скрипте `test` (SQLite шумит на каждый процесс);
  `bash -n deploy/restore.sh`; минимальная версия Node из `engines` не прогоняется.
- **Документы**: раздел «Структура» в CLAUDE.md не описывает ~40 файлов, среди них целые
  подсистемы — `shared/src/{crystals,vip,power}.ts`, `server/src/auth/*`, `config.ts`,
  `client/src/{shop,powerPanel,input,camera,cityCamera}.ts`, `.github/workflows/uptime.yml`;
  правило говорит «таблицы `shared/balance/*.json`», файл один — `balance.json`; README
  дублирует 7 команд из CLAUDE.md; имя проекта расходится (`TheGame`/`thegame` против
  `thousandrealms`). `docs/backlog.md`: 27 открытых пунктов разбросаны по всем этапам, указателя
  «следующий срез» нет — нужен блок «Сейчас / Следующее / Ждёт владельца» в начале.

## 5. Порядок работ

Каждая строка — отдельный срез с записью в `docs/backlog.md`; все оставляют `npm run check`
зелёным.

| # | Срез | Размер | Зачем сейчас |
| --- | --- | --- | --- |
| 1 | Исправления п. 3.1–3.5 (watch.ts, main.ts, сплэш, тики, .env.example, CI) | S–M | баги, видимые игроку и владельцу |
| 2 | Решения п. 3.6 в `docs/decisions.md` | S | без них рефакторинг боя и бонусов нельзя начинать |
| 3 | A2 — `testWorld.ts` | M | все следующие шаги правят тесты |
| 4 | A3 — чистые функции в shared (марши, разгрузка, потери, дележ, цена, `byLevel`, `time.ts`) | M | снимает копии до разреза game.ts |
| 5 | Индексы одной миграцией (№36) + транзакции внутри методов + вехи только при изменении | S | дёшево, готовит store к росту |
| 6 | B1 шаги 1–2 — `sendArmy`, `cityAction`, `requirePlayer`, `balance` геттером в alliances | M | −200 строк, выравнивает ответы |
| 7 | B2 — `app.ts`: `statusOf`, `cityAction`, таблица, файлы, тесты на 20 ручек | L | независим от game.ts |
| 8 | B4 п. 2–5 — тост/ошибки/действие, лист, `dom.ts`, `api.ts` | M | готовит почву для map.ts |
| 9 | B3 — store.ts по таблицам, помощники, «уровень замка» | L | механика, безопасно |
| 10 | B1 шаги 3–4 — календарь и виды | M | |
| 11 | B4 п. 1 — `map.ts` | L | |
| 12 | B1 шаг 5 — `settle/` (события и сборы) | L | последним: боевая логика, нужны 4, 6, 10 |
| 13 | `fogOf` одним запросом, `power` колонкой; проверка `npm run load` | M | когда появятся сотни игроков в альянсах |
| 14 | Ярус C — по одному пункту в хвост любого среза, который трогает те же файлы | S | |

## 6. Как проводился аудит

`npm run check` на чистом клоне; метрики по размеру функций и файлов; поиск кросс-слоевых
импортов (их нет, кроме тестов shared/client, берущих `loadBalance` с сервера); поиск повторяющихся
окон по 7 строк (мало: 22 внутри `game.ts`, 17 внутри `map.ts`, 10 между `sprites.ts` и
`citySprites.ts`); затем шесть независимых разборов по зонам (game.ts; store и live; HTTP и
службы; клиент; shared; тесты, документы, инструменты, деплой) с перекрёстной проверкой самых
весомых утверждений чтением кода.
