# Правила для Claude

- iOS-задачи приходят только через `tasks/ios/NNN.md`; итог — `tasks/ios/NNN.result.md` рядом.
- Зона правок Claude на Mac — `ios/` (и файлы результата в `tasks/ios/`). Серверный код, Publish, БД и production не трогать; серверную ошибку описать в `.result.md` как задачу для Replit.
- `ios/TalkHint.xcodeproj` хранится в репозитории (нужен Xcode Cloud). Кто меняет `ios/project.yml` — запускает `cd ios && xcodegen generate` и коммитит обновлённый `TalkHint.xcodeproj` в том же коммите. Повторный `xcodegen generate` должен оставлять `git status` пустым. `project.pbxproj` и схемы вручную не правь.
