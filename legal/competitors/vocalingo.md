# VocaLingo

- **ID в базе:** COMP-654c135e-f96b-462f-af4d-bcaf316284cd
- **Ревизия:** v4
- **Дата снимка:** 2026-10-25
- **Разработчик:** Umakhan PRO LLC
- **Сайт:** https://www.vocalingo.app/en
- **App Store:** https://apps.apple.com/us/app/vocalingo-ai-voice-translator/id6758815817

## Полный снимок карточки из Dev БД (как есть, JSON)

```json
{
  "name": "VocaLingo",
  "offer": {
    "numbers": "Проверка собственного номера или аренда виртуального; конкретный список стран и доступность номеров не подтверждены.",
    "regions": "Входящие на iOS/Android, исходящие web/iOS/Android — это платформы, не подтверждение стран сервиса или присутствия клиентов.",
    "channels": "Справка: web — исходящие; iOS/Android — исходящие и входящие при наличии verified/virtual number. Для исходящих требуется caller ID. Языки медиа/текста нельзя автоматически считать языками звонка.",
    "features": "Translation либо текстовый call copilot / AI Assistant: говорит пользователь. Переключение режима требует завершить звонок. История содержит детали, режим и AI-события; запись — когда доступна. Контакты и выбор своего/виртуального номера описаны в справке.",
    "languages": "Медиа и текст: 100+. RU/ES представлены в медиа. Точное число языков телефонных звонков не подтверждено; 80 языков travel voice — отдельный инструмент, не звонки."
  },
  "plans": [
    {
      "id": "voca-web-month",
      "kind": "subscription",
      "name": "Premium — сайт",
      "price": 14.99,
      "period": "month",
      "region": "Сайт; географическая доступность покупки не подтверждена",
      "currency": "USD",
      "evidence": {
        "note": "Цена и наименование покупки опубликованы в данном канале; это не доказательство состава всех функций",
        "status": "official_claim",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://www.vocalingo.app/en"
        ]
      },
      "overages": "Точная доплата и единый денежный тариф не подтверждены",
      "sourceUrl": "https://www.vocalingo.app/en",
      "includedSms": "Количество не подтверждено",
      "limitations": "Проверить доступность и полные условия покупки в приложении; не считать неизвестные объёмы нулевыми",
      "includedUnits": {
        "unit": "tokens",
        "amount": 1000
      },
      "includedCredits": "1000 tokens; единицы не приравниваются друг к другу",
      "includedMinutes": "Количество не подтверждено; нет доказанного перевода единиц в минуты",
      "includedNumbers": "Количество и состав не подтверждены",
      "purchaseChannel": "Сайт"
    },
    {
      "id": "voca-web-year",
      "kind": "subscription",
      "name": "Premium — сайт",
      "price": 99,
      "period": "year",
      "region": "Сайт; географическая доступность покупки не подтверждена",
      "currency": "USD",
      "evidence": {
        "note": "Цена и наименование покупки опубликованы в данном канале; это не доказательство состава всех функций",
        "status": "official_claim",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://www.vocalingo.app/en"
        ]
      },
      "overages": "Точная доплата и единый денежный тариф не подтверждены",
      "sourceUrl": "https://www.vocalingo.app/en",
      "includedSms": "Количество не подтверждено",
      "limitations": "Проверить доступность и полные условия покупки в приложении; не считать неизвестные объёмы нулевыми",
      "includedUnits": {
        "unit": "tokens",
        "amount": 12000
      },
      "includedCredits": "12000 tokens; единицы не приравниваются друг к другу",
      "includedMinutes": "Количество не подтверждено; нет доказанного перевода единиц в минуты",
      "includedNumbers": "Количество и состав не подтверждены",
      "purchaseChannel": "Сайт"
    },
    {
      "id": "voca-web-100",
      "kind": "credit_pack",
      "name": "100 tokens — сайт",
      "price": 2.99,
      "period": "one_time",
      "region": "Сайт; географическая доступность покупки не подтверждена",
      "currency": "USD",
      "evidence": {
        "note": "Цена и наименование покупки опубликованы в данном канале; это не доказательство состава всех функций",
        "status": "official_claim",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://www.vocalingo.app/en"
        ]
      },
      "overages": "Точная доплата и единый денежный тариф не подтверждены",
      "sourceUrl": "https://www.vocalingo.app/en",
      "includedSms": "Количество не подтверждено",
      "limitations": "Проверить доступность и полные условия покупки в приложении; не считать неизвестные объёмы нулевыми",
      "includedUnits": {
        "unit": "tokens",
        "amount": 100
      },
      "includedCredits": "100 tokens; единицы не приравниваются друг к другу",
      "includedMinutes": "Количество не подтверждено; нет доказанного перевода единиц в минуты",
      "includedNumbers": "Количество и состав не подтверждены",
      "purchaseChannel": "Сайт"
    },
    {
      "id": "voca-web-500",
      "kind": "credit_pack",
      "name": "500 tokens — сайт",
      "price": 13.99,
      "period": "one_time",
      "region": "Сайт; географическая доступность покупки не подтверждена",
      "currency": "USD",
      "evidence": {
        "note": "Цена и наименование покупки опубликованы в данном канале; это не доказательство состава всех функций",
        "status": "official_claim",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://www.vocalingo.app/en"
        ]
      },
      "overages": "Точная доплата и единый денежный тариф не подтверждены",
      "sourceUrl": "https://www.vocalingo.app/en",
      "includedSms": "Количество не подтверждено",
      "limitations": "Проверить доступность и полные условия покупки в приложении; не считать неизвестные объёмы нулевыми",
      "includedUnits": {
        "unit": "tokens",
        "amount": 500
      },
      "includedCredits": "500 tokens; единицы не приравниваются друг к другу",
      "includedMinutes": "Количество не подтверждено; нет доказанного перевода единиц в минуты",
      "includedNumbers": "Количество и состав не подтверждены",
      "purchaseChannel": "Сайт"
    },
    {
      "id": "voca-web-1000",
      "kind": "credit_pack",
      "name": "1000 tokens — сайт",
      "price": 24.99,
      "period": "one_time",
      "region": "Сайт; географическая доступность покупки не подтверждена",
      "currency": "USD",
      "evidence": {
        "note": "Цена и наименование покупки опубликованы в данном канале; это не доказательство состава всех функций",
        "status": "official_claim",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://www.vocalingo.app/en"
        ]
      },
      "overages": "Точная доплата и единый денежный тариф не подтверждены",
      "sourceUrl": "https://www.vocalingo.app/en",
      "includedSms": "Количество не подтверждено",
      "limitations": "Проверить доступность и полные условия покупки в приложении; не считать неизвестные объёмы нулевыми",
      "includedUnits": {
        "unit": "tokens",
        "amount": 1000
      },
      "includedCredits": "1000 tokens; единицы не приравниваются друг к другу",
      "includedMinutes": "Количество не подтверждено; нет доказанного перевода единиц в минуты",
      "includedNumbers": "Количество и состав не подтверждены",
      "purchaseChannel": "Сайт"
    },
    {
      "id": "voca-web-5000",
      "kind": "credit_pack",
      "name": "5000 tokens — сайт",
      "price": 99.99,
      "period": "one_time",
      "region": "Сайт; географическая доступность покупки не подтверждена",
      "currency": "USD",
      "evidence": {
        "note": "Цена и наименование покупки опубликованы в данном канале; это не доказательство состава всех функций",
        "status": "official_claim",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://www.vocalingo.app/en"
        ]
      },
      "overages": "Точная доплата и единый денежный тариф не подтверждены",
      "sourceUrl": "https://www.vocalingo.app/en",
      "includedSms": "Количество не подтверждено",
      "limitations": "Проверить доступность и полные условия покупки в приложении; не считать неизвестные объёмы нулевыми",
      "includedUnits": {
        "unit": "tokens",
        "amount": 5000
      },
      "includedCredits": "5000 tokens; единицы не приравниваются друг к другу",
      "includedMinutes": "Количество не подтверждено; нет доказанного перевода единиц в минуты",
      "includedNumbers": "Количество и состав не подтверждены",
      "purchaseChannel": "Сайт"
    },
    {
      "id": "voca-store-month",
      "kind": "subscription",
      "name": "Premium Monthly",
      "price": 14.99,
      "period": "month",
      "region": "US App Store",
      "currency": "USD",
      "evidence": {
        "note": "Цена и наименование покупки опубликованы в данном канале; это не доказательство состава всех функций",
        "status": "official_claim",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://apps.apple.com/us/app/vocalingo-ai-voice-translator/id6758815817"
        ]
      },
      "overages": "Точная доплата и единый денежный тариф не подтверждены",
      "sourceUrl": "https://apps.apple.com/us/app/vocalingo-ai-voice-translator/id6758815817",
      "includedSms": "Количество не подтверждено",
      "limitations": "Проверить доступность и полные условия покупки в приложении; не считать неизвестные объёмы нулевыми",
      "includedCredits": "Не подтверждено",
      "includedMinutes": "Количество не подтверждено; нет доказанного перевода единиц в минуты",
      "includedNumbers": "Количество и состав не подтверждены",
      "purchaseChannel": "US App Store"
    },
    {
      "id": "voca-store-year",
      "kind": "subscription",
      "name": "Premium Annual",
      "price": 99.99,
      "period": "year",
      "region": "US App Store",
      "currency": "USD",
      "evidence": {
        "note": "Цена и наименование покупки опубликованы в данном канале; это не доказательство состава всех функций",
        "status": "official_claim",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://apps.apple.com/us/app/vocalingo-ai-voice-translator/id6758815817"
        ]
      },
      "overages": "Точная доплата и единый денежный тариф не подтверждены",
      "sourceUrl": "https://apps.apple.com/us/app/vocalingo-ai-voice-translator/id6758815817",
      "includedSms": "Количество не подтверждено",
      "limitations": "Проверить доступность и полные условия покупки в приложении; не считать неизвестные объёмы нулевыми",
      "includedCredits": "Не подтверждено",
      "includedMinutes": "Количество не подтверждено; нет доказанного перевода единиц в минуты",
      "includedNumbers": "Количество и состав не подтверждены",
      "purchaseChannel": "US App Store"
    },
    {
      "id": "voca-store-100",
      "kind": "credit_pack",
      "name": "100 tokens",
      "price": 2.99,
      "period": "one_time",
      "region": "US App Store",
      "currency": "USD",
      "evidence": {
        "note": "Цена и наименование покупки опубликованы в данном канале; это не доказательство состава всех функций",
        "status": "official_claim",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://apps.apple.com/us/app/vocalingo-ai-voice-translator/id6758815817"
        ]
      },
      "overages": "Точная доплата и единый денежный тариф не подтверждены",
      "sourceUrl": "https://apps.apple.com/us/app/vocalingo-ai-voice-translator/id6758815817",
      "includedSms": "Количество не подтверждено",
      "limitations": "Проверить доступность и полные условия покупки в приложении; не считать неизвестные объёмы нулевыми",
      "includedUnits": {
        "unit": "tokens",
        "amount": 100
      },
      "includedCredits": "100 tokens; единицы не приравниваются друг к другу",
      "includedMinutes": "Количество не подтверждено; нет доказанного перевода единиц в минуты",
      "includedNumbers": "Количество и состав не подтверждены",
      "purchaseChannel": "US App Store"
    },
    {
      "id": "voca-store-300",
      "kind": "credit_pack",
      "name": "300 tokens",
      "price": 6.99,
      "period": "one_time",
      "region": "US App Store",
      "currency": "USD",
      "evidence": {
        "note": "Цена и наименование покупки опубликованы в данном канале; это не доказательство состава всех функций",
        "status": "official_claim",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://apps.apple.com/us/app/vocalingo-ai-voice-translator/id6758815817"
        ]
      },
      "overages": "Точная доплата и единый денежный тариф не подтверждены",
      "sourceUrl": "https://apps.apple.com/us/app/vocalingo-ai-voice-translator/id6758815817",
      "includedSms": "Количество не подтверждено",
      "limitations": "Проверить доступность и полные условия покупки в приложении; не считать неизвестные объёмы нулевыми",
      "includedUnits": {
        "unit": "tokens",
        "amount": 300
      },
      "includedCredits": "300 tokens; единицы не приравниваются друг к другу",
      "includedMinutes": "Количество не подтверждено; нет доказанного перевода единиц в минуты",
      "includedNumbers": "Количество и состав не подтверждены",
      "purchaseChannel": "US App Store"
    },
    {
      "id": "voca-store-500",
      "kind": "credit_pack",
      "name": "500 tokens",
      "price": 10.99,
      "period": "one_time",
      "region": "US App Store",
      "currency": "USD",
      "evidence": {
        "note": "Цена и наименование покупки опубликованы в данном канале; это не доказательство состава всех функций",
        "status": "official_claim",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://apps.apple.com/us/app/vocalingo-ai-voice-translator/id6758815817"
        ]
      },
      "overages": "Точная доплата и единый денежный тариф не подтверждены",
      "sourceUrl": "https://apps.apple.com/us/app/vocalingo-ai-voice-translator/id6758815817",
      "includedSms": "Количество не подтверждено",
      "limitations": "Проверить доступность и полные условия покупки в приложении; не считать неизвестные объёмы нулевыми",
      "includedUnits": {
        "unit": "tokens",
        "amount": 500
      },
      "includedCredits": "500 tokens; единицы не приравниваются друг к другу",
      "includedMinutes": "Количество не подтверждено; нет доказанного перевода единиц в минуты",
      "includedNumbers": "Количество и состав не подтверждены",
      "purchaseChannel": "US App Store"
    },
    {
      "id": "voca-store-1000",
      "kind": "credit_pack",
      "name": "1000 tokens",
      "price": 19.99,
      "period": "one_time",
      "region": "US App Store",
      "currency": "USD",
      "evidence": {
        "note": "Цена и наименование покупки опубликованы в данном канале; это не доказательство состава всех функций",
        "status": "official_claim",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://apps.apple.com/us/app/vocalingo-ai-voice-translator/id6758815817"
        ]
      },
      "overages": "Точная доплата и единый денежный тариф не подтверждены",
      "sourceUrl": "https://apps.apple.com/us/app/vocalingo-ai-voice-translator/id6758815817",
      "includedSms": "Количество не подтверждено",
      "limitations": "Проверить доступность и полные условия покупки в приложении; не считать неизвестные объёмы нулевыми",
      "includedUnits": {
        "unit": "tokens",
        "amount": 1000
      },
      "includedCredits": "1000 tokens; единицы не приравниваются друг к другу",
      "includedMinutes": "Количество не подтверждено; нет доказанного перевода единиц в минуты",
      "includedNumbers": "Количество и состав не подтверждены",
      "purchaseChannel": "US App Store"
    },
    {
      "id": "voca-store-5000",
      "kind": "credit_pack",
      "name": "5000 tokens",
      "price": 89.99,
      "period": "one_time",
      "region": "US App Store",
      "currency": "USD",
      "evidence": {
        "note": "Цена и наименование покупки опубликованы в данном канале; это не доказательство состава всех функций",
        "status": "official_claim",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://apps.apple.com/us/app/vocalingo-ai-voice-translator/id6758815817"
        ]
      },
      "overages": "Точная доплата и единый денежный тариф не подтверждены",
      "sourceUrl": "https://apps.apple.com/us/app/vocalingo-ai-voice-translator/id6758815817",
      "includedSms": "Количество не подтверждено",
      "limitations": "Проверить доступность и полные условия покупки в приложении; не считать неизвестные объёмы нулевыми",
      "includedUnits": {
        "unit": "tokens",
        "amount": 5000
      },
      "includedCredits": "5000 tokens; единицы не приравниваются друг к другу",
      "includedMinutes": "Количество не подтверждено; нет доказанного перевода единиц в минуты",
      "includedNumbers": "Количество и состав не подтверждены",
      "purchaseChannel": "US App Store"
    },
    {
      "id": "voca-store-10000",
      "kind": "credit_pack",
      "name": "10000 tokens",
      "price": 300,
      "period": "one_time",
      "region": "US App Store",
      "currency": "USD",
      "evidence": {
        "note": "Цена и наименование покупки опубликованы в данном канале; это не доказательство состава всех функций",
        "status": "official_claim",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://apps.apple.com/us/app/vocalingo-ai-voice-translator/id6758815817"
        ]
      },
      "overages": "Точная доплата и единый денежный тариф не подтверждены",
      "sourceUrl": "https://apps.apple.com/us/app/vocalingo-ai-voice-translator/id6758815817",
      "includedSms": "Количество не подтверждено",
      "limitations": "Проверить доступность и полные условия покупки в приложении; не считать неизвестные объёмы нулевыми",
      "includedUnits": {
        "unit": "tokens",
        "amount": 10000
      },
      "includedCredits": "10000 tokens; единицы не приравниваются друг к другу",
      "includedMinutes": "Количество не подтверждено; нет доказанного перевода единиц в минуты",
      "includedNumbers": "Количество и состав не подтверждены",
      "purchaseChannel": "US App Store"
    }
  ],
  "dossier": {
    "scale": {
      "active": {
        "value": null,
        "evidence": {
          "note": "Проверенное значение не получено. Загрузки, регистрации, активные и платящие — разные метрики; выручка из загрузок и цены не вычисляется.",
          "status": "unknown",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://www.vocalingo.app/en"
          ]
        }
      },
      "paying": {
        "value": null,
        "evidence": {
          "note": "Проверенное значение не получено. Загрузки, регистрации, активные и платящие — разные метрики; выручка из загрузок и цены не вычисляется.",
          "status": "unknown",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://www.vocalingo.app/en"
          ]
        }
      },
      "revenue": {
        "value": "≈$1.0K/мес iOS по AppRank; не официальная выручка компании. $12K — annualized ×12, не измеренная годовая выручка.",
        "evidence": {
          "note": "Период сбора на карточке отсутствует. AppRank указывает сторонние legacy-оценки, включая Sensor Tower; веб/Android и полный доход не покрываются. Статистика отзывов на странице также внутренне противоречива, требуется осторожность.",
          "status": "independent_estimate",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://apprank.io/vocalingo-ai-voice-translator-5817",
            "https://apprank.io/methodology"
          ]
        }
      },
      "downloads": {
        "value": "Android / Google Play: 10K+ Downloads — накопительный публичный порог; не iOS, не активные или платящие.",
        "evidence": {
          "note": "Счётчик прочитан 25.10.2026; обновление приложения 24.10.2026. Поисковый кэш показывал 100+, поэтому кэш не используем как временной ряд или доказательство роста.",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://play.google.com/store/apps/details?hl=en_US&id=app.umakhan.vocalingo"
          ]
        }
      },
      "registered": {
        "value": null,
        "evidence": {
          "note": "Проверенное значение не получено. Загрузки, регистрации, активные и платящие — разные метрики; выручка из загрузок и цены не вычисляется.",
          "status": "unknown",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://www.vocalingo.app/en"
          ]
        }
      }
    },
    "avatar": {
      "presence": {
        "value": null,
        "evidence": {
          "note": "Не подтверждено. Иконка, декоративный круг, демовидео и липсинк переведённого видео не доказывают живого аватара собеседника.",
          "status": "unknown",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://www.vocalingo.app/en"
          ]
        }
      },
      "rendering": {
        "value": null,
        "evidence": {
          "note": "Не подтверждено. Иконка, декоративный круг, демовидео и липсинк переведённого видео не доказывают живого аватара собеседника.",
          "status": "unknown",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://www.vocalingo.app/en"
          ]
        }
      },
      "appearance": {
        "value": null,
        "evidence": {
          "note": "Не подтверждено. Иконка, декоративный круг, демовидео и липсинк переведённого видео не доказывают живого аватара собеседника.",
          "status": "unknown",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://www.vocalingo.app/en"
          ]
        }
      },
      "voice_link": {
        "value": null,
        "evidence": {
          "note": "Не подтверждено. Иконка, декоративный круг, демовидео и липсинк переведённого видео не доказывают живого аватара собеседника.",
          "status": "unknown",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://www.vocalingo.app/en"
          ]
        }
      },
      "customization": {
        "value": null,
        "evidence": {
          "note": "Не подтверждено. Иконка, декоративный круг, демовидео и липсинк переведённого видео не доказывают живого аватара собеседника.",
          "status": "unknown",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://www.vocalingo.app/en"
          ]
        }
      },
      "speech_lipsync": {
        "value": null,
        "evidence": {
          "note": "Не подтверждено. Иконка, декоративный круг, демовидео и липсинк переведённого видео не доказывают живого аватара собеседника.",
          "status": "unknown",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://www.vocalingo.app/en"
          ]
        }
      }
    },
    "funding": [],
    "technical": [
      {
        "id": "live-telephony",
        "tool": "Живой телефонный звонок",
        "layer": "telephony",
        "scope": "live_call",
        "evidence": {
          "note": "Конкретный провайдер / модель живого звонка не подтверждены. Упоминания других инструментов нельзя переносить на live-звонок.",
          "status": "unknown",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://help.vocalingo.app/en/help/articles/0276096-how-ai-calls-work"
          ]
        },
        "provider": null
      },
      {
        "id": "live-stt",
        "tool": "Живой телефонный звонок",
        "layer": "stt",
        "scope": "live_call",
        "evidence": {
          "note": "Конкретный провайдер / модель живого звонка не подтверждены. Упоминания других инструментов нельзя переносить на live-звонок.",
          "status": "unknown",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://help.vocalingo.app/en/help/articles/0276096-how-ai-calls-work"
          ]
        },
        "provider": null
      },
      {
        "id": "live-llm",
        "tool": "Живой телефонный звонок",
        "layer": "llm",
        "scope": "live_call",
        "evidence": {
          "note": "Конкретный провайдер / модель живого звонка не подтверждены. Упоминания других инструментов нельзя переносить на live-звонок.",
          "status": "unknown",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://help.vocalingo.app/en/help/articles/0276096-how-ai-calls-work"
          ]
        },
        "provider": null
      },
      {
        "id": "live-translation",
        "tool": "Живой телефонный звонок",
        "layer": "translation",
        "scope": "live_call",
        "evidence": {
          "note": "Конкретный провайдер / модель живого звонка не подтверждены. Упоминания других инструментов нельзя переносить на live-звонок.",
          "status": "unknown",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://help.vocalingo.app/en/help/articles/0276096-how-ai-calls-work"
          ]
        },
        "provider": null
      },
      {
        "id": "live-tts",
        "tool": "Живой телефонный звонок",
        "layer": "tts",
        "scope": "live_call",
        "evidence": {
          "note": "Конкретный провайдер / модель живого звонка не подтверждены. Упоминания других инструментов нельзя переносить на live-звонок.",
          "status": "unknown",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://help.vocalingo.app/en/help/articles/0276096-how-ai-calls-work"
          ]
        },
        "provider": null
      },
      {
        "id": "translate-audio",
        "tool": "Translate Audio",
        "layer": "translation",
        "scope": "file_tool",
        "evidence": {
          "note": "Официальная таблица обработки данных по инструментам. Не распространять эти провайдеры/модели на живую телефонию; Twilio/Retell не подтверждены.",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://help.vocalingo.app/en/help/articles/2052635-how-vocalingo-processes-your-data"
          ]
        },
        "provider": "OpenAI; ElevenLabs; MiniMax; Heygen"
      },
      {
        "id": "translate-video",
        "tool": "Translate Video",
        "layer": "translation",
        "scope": "file_tool",
        "evidence": {
          "note": "Официальная таблица обработки данных по инструментам. Не распространять эти провайдеры/модели на живую телефонию; Twilio/Retell не подтверждены.",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://help.vocalingo.app/en/help/articles/2052635-how-vocalingo-processes-your-data"
          ]
        },
        "provider": "HeyGen native API v3; ElevenLabs"
      },
      {
        "id": "speech-text",
        "tool": "Speech to Text — аудиофайл",
        "layer": "stt",
        "scope": "file_tool",
        "evidence": {
          "note": "Официальная таблица обработки данных по инструментам. Не распространять эти провайдеры/модели на живую телефонию; Twilio/Retell не подтверждены.",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://help.vocalingo.app/en/help/articles/2052635-how-vocalingo-processes-your-data"
          ]
        },
        "provider": "OpenAI; ElevenLabs"
      },
      {
        "id": "video-text",
        "tool": "Video to Text — извлечённое аудио",
        "layer": "stt",
        "scope": "file_tool",
        "evidence": {
          "note": "Официальная таблица обработки данных по инструментам. Не распространять эти провайдеры/модели на живую телефонию; Twilio/Retell не подтверждены.",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://help.vocalingo.app/en/help/articles/2052635-how-vocalingo-processes-your-data"
          ]
        },
        "provider": "ElevenLabs Scribe v2"
      },
      {
        "id": "analysis",
        "tool": "Text Analysis — аудиофайл или текст",
        "layer": "llm",
        "scope": "file_tool",
        "evidence": {
          "note": "Официальная таблица обработки данных по инструментам. Не распространять эти провайдеры/модели на живую телефонию; Twilio/Retell не подтверждены.",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://help.vocalingo.app/en/help/articles/2052635-how-vocalingo-processes-your-data"
          ]
        },
        "provider": "OpenAI; Anthropic"
      },
      {
        "id": "tts-tool",
        "tool": "Text to Speech — введённый текст",
        "layer": "tts",
        "scope": "file_tool",
        "evidence": {
          "note": "Официальная таблица обработки данных по инструментам. Не распространять эти провайдеры/модели на живую телефонию; Twilio/Retell не подтверждены.",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://help.vocalingo.app/en/help/articles/2052635-how-vocalingo-processes-your-data"
          ]
        },
        "provider": "OpenAI; MiniMax; Alibaba (Qwen)"
      },
      {
        "id": "voice-create",
        "tool": "Custom Voice creation — запись",
        "layer": "tts",
        "scope": "file_tool",
        "evidence": {
          "note": "Официальная таблица обработки данных по инструментам. Не распространять эти провайдеры/модели на живую телефонию; Twilio/Retell не подтверждены.",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://help.vocalingo.app/en/help/articles/2052635-how-vocalingo-processes-your-data"
          ]
        },
        "provider": "MiniMax; Alibaba (Qwen)"
      },
      {
        "id": "ai-chat",
        "tool": "AI Chat — сообщения и вложения",
        "layer": "llm",
        "scope": "chat",
        "evidence": {
          "note": "Официальная таблица обработки данных по инструментам. Не распространять эти провайдеры/модели на живую телефонию; Twilio/Retell не подтверждены.",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://help.vocalingo.app/en/help/articles/2052635-how-vocalingo-processes-your-data"
          ]
        },
        "provider": "OpenAI; Anthropic; Google; DeepSeek; xAI"
      },
      {
        "id": "research-backend",
        "tool": "Общий backend по манифесту",
        "layer": "technology",
        "scope": "platform",
        "evidence": {
          "note": "Заявлено разработчиком; не доказывает конкретного оператора телефонного транспорта или архитектуру live calls.",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://www.vocalingo.app/llms.txt"
          ]
        },
        "provider": "Node.js; Supabase PostgreSQL"
      },
      {
        "id": "research-media-pipeline",
        "tool": "Первичный Translate Audio",
        "layer": "translation",
        "scope": "file_tool",
        "evidence": {
          "note": "Справка указывает default first pipeline translation; выбор модели применяется к повторным переводам. Не модель телефонных подсказок.",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://help.vocalingo.app/en/articles/4600216-token-pricing-for-each-tool"
          ]
        },
        "provider": "Gemini 3.8 Flash"
      },
      {
        "id": "research-chat-models",
        "tool": "Названия моделей в обновлении 30.09.2026",
        "layer": "llm",
        "scope": "chat",
        "evidence": {
          "note": "Передаём названия из журнала разработчика, не верифицируем наличие/модели через API. Манифест перечисляет более ранние модели; не подменять этим live-call LLM.",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://feedback.vocalingo.app/en/changelog"
          ]
        },
        "provider": "GPT 6 Astra/Sol/Luna; Claude Fable 5.1/Opus 5.5/Sonnet 5.5; Gemini 3.8 Flash; DeepSeek V4.1; Grok 4.7"
      }
    ],
    "offerFacts": [
      {
        "id": "modes",
        "title": "Разные режимы звонка",
        "value": "Translation ИЛИ AI Assistant. Во втором режиме пользователь говорит сам; для смены режима звонок нужно завершить.",
        "evidence": {
          "note": "Официальное заявление, не живой тест",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://help.vocalingo.app/en/help/articles/9323243-ai-assistant-mode-during-calls"
          ]
        }
      },
      {
        "id": "platforms",
        "title": "Платформы звонков",
        "value": "Исходящие: web/iOS/Android. Входящие: iOS/Android при подтверждённом или виртуальном номере.",
        "evidence": {
          "note": "Официальное заявление, не живой тест",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://help.vocalingo.app/en/help/articles/0276096-how-ai-calls-work"
          ]
        }
      },
      {
        "id": "media-mcp",
        "title": "Медиа, клонирование, MCP",
        "value": "Перевод медиа, клонирование голоса, AI-чат и MCP официально заявлены; это не доказательство автономного телефонного секретаря.",
        "evidence": {
          "note": "Официальное заявление, не живой тест",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://www.vocalingo.app/en"
          ]
        }
      },
      {
        "id": "travel-voice",
        "title": "Отдельный travel voice translator",
        "value": "80 языков для двухстороннего голосового общения в отдельном инструменте. Не приравнивать к языкам телефонных звонков.",
        "evidence": {
          "note": "Официальное заявление, не живой тест",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://apps.apple.com/us/app/vocalingo-ai-voice-translator/id6758815817"
          ]
        }
      },
      {
        "id": "media-lipsync",
        "title": "Липсинк переведённого видео",
        "value": "Обработка загруженного видео заявлена. Живой аватар собеседника в AI-чате этим не подтверждается.",
        "evidence": {
          "note": "Официальное заявление, не живой тест",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://www.vocalingo.app/en"
          ]
        }
      },
      {
        "id": "research-full-tools",
        "title": "Полное публичное предложение",
        "value": "Аудиоперевод с сохранением голоса; видео-перевод/дубляж; видео-липсинк; субтитры; аудио/видео→текст с итогами; TTS и сохранённые голоса; туристический голосовой и текстовый/фото-перевод; звонки с переводом или подсказками; скачивание видео; Voice Changer; мультимодельный чат.",
        "evidence": {
          "note": "Каталог разработчика; не подтверждает одинаковую поддержку функций на всех платформах или успешные тесты.",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://www.vocalingo.app/llms.txt"
          ]
        }
      },
      {
        "id": "research-language-scope",
        "title": "Языки: функции и расхождения",
        "value": "Аудиоперевод: 107 по llms.txt, 100+ в магазинах. Видео: 100+ по манифесту, ElevenLabs Dubbing v2 — 90+ по обновлению 23.08. Туристический: 64+ в манифесте/справке против 80 в магазинах. Эти числа не являются числом языков телефонных звонков. RU/ES представлены в медиа; live-call поддержка отдельно не проверена.",
        "evidence": {
          "note": "Дополнительные источники: https://feedback.vocalingo.app/en/changelog; магазины. Публикация манифеста не датирована, проверка 2026-10-25. Не суммировать языки и не переносить охват между функциями/моделями.",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://www.vocalingo.app/llms.txt"
          ]
        }
      },
      {
        "id": "research-chat",
        "title": "AI-чат и организационные функции",
        "value": "Голосовой режим до 60 минут, вложения, веб-поиск/deep research, генерация изображений, code interpreter, проекты, база знаний и память заявлены. Google Play также заявляет reminders, поиск мест/маршрутов и сравнение цен. Напоминания не доказывают интеграцию с внешним календарём, почтой или SMS.",
        "evidence": {
          "note": "Официальное описание магазина и llms.txt; не тестировались. Иконка и голосовой режим не доказывают живой аватар.",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://play.google.com/store/apps/details?hl=en_US&id=app.umakhan.vocalingo"
          ]
        }
      },
      {
        "id": "research-roadmap-observed",
        "title": "Развитие по журналу обновлений",
        "value": "14.04.2026 v1.31 — телефонные звонки; 24.07 v1.56 — MCP и голосовые перебивания в чате; 30.09 v1.69 — shared caller ID, Siri/Shortcuts, новые модели; 11.10 v1.71 — индикация соединения/обрыва AI Calls; 24.10 v1.73 — Voice Changer и сохранение результатов при уходе из приложения.",
        "evidence": {
          "note": "Датированные заявления разработчика. Направление развития продукта, не доказательство роста аудитории или удержания.",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://feedback.vocalingo.app/en/changelog"
          ]
        }
      },
      {
        "id": "snapshot-20261025",
        "title": "Снимок и границы проверки",
        "value": "Снимок 25.10.2026: источники проверены / на согласовании. Это проверка заявлений, не живой тест. Приёмка продукта не подтверждена. Дата первого обнаружения и дата выпуска не установлены.\nTranslation либо текстовый call copilot / AI Assistant: говорит пользователь. Переключение режима требует завершить звонок. История содержит детали, режим и AI-события; запись — когда доступна. Контакты и выбор своего/виртуального номера описаны в справке.\nАвтономный исходящий или входящий секретарь не подтверждён. Реальная задержка/полезность подсказок, затраты по конкретному сценарию и фактическое переключение на iPhone не проверены.\nПовторное чтение указанных публичных страниц Replit: 2026-10-26, не дата живого теста или появления функции. Публичные страницы могут изменяться; историческая дата снимка взята из переданного материала, повторное чтение не доказывает весь их вид в прошлом.",
        "evidence": {
          "note": "Снимок и переданные договорённости 25.10.2026; статус результата/приёмки отделён от заявления сайта. Все установки, подписки, тестовые звонки и проверки внутри мобильных приложений выполняет Сергей. Отдельной должности тестировщика конкурентов нет. Аналитик проверяет публичные источники, продукт принимает результат и обновляет тот же паспорт с источником «тест владельца», затем возвращает решение аналитику.",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://help.vocalingo.app/en/help/articles/9323243-ai-assistant-mode-during-calls",
            "https://help.vocalingo.app/en/help/articles/0276096-how-ai-calls-work"
          ]
        }
      },
      {
        "id": "comparison-current-talkhint",
        "title": "Сравнение с ТЕКУЩИМ TalkHint — на согласовании",
        "value": "Сценарий текстовых подсказок пересекается с подтверждённым владельцем Copilot TalkHint, перевод — с переводчиком. VocaLingo оставляет разговор пользователю; у TalkHint также описаны исходящие поручения Кате. Это различие сценариев, а не вывод о качестве. Переключение режимов TalkHint этим исследованием не проверялось.\nОснование TalkHint: TH-PRODUCT v2, DOC-TALKHINT-PRODUCT-PASSPORT v1, «В разработке» / «На согласовании», снимок 25.10.2026. Цены/общие лимиты TalkHint не утверждены. Это не объективный рейтинг ближайших конкурентов.",
        "evidence": {
          "note": "Снимок и переданные договорённости 25.10.2026; статус результата/приёмки отделён от заявления сайта. Все установки, подписки, тестовые звонки и проверки внутри мобильных приложений выполняет Сергей. Отдельной должности тестировщика конкурентов нет. Аналитик проверяет публичные источники, продукт принимает результат и обновляет тот же паспорт с источником «тест владельца», затем возвращает решение аналитику.",
          "status": "planned",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://help.vocalingo.app/en/help/articles/9323243-ai-assistant-mode-during-calls",
            "https://help.vocalingo.app/en/help/articles/0276096-how-ai-calls-work"
          ]
        }
      },
      {
        "id": "comparison-planned-talkhint",
        "title": "Сравнение с ЗАПЛАНИРОВАННЫМ TalkHint — отдельно от готовности",
        "value": "Целевая концепция TalkHint: единая помощница/чат для личных и бизнес-дел, связанная история контактов, календарь/напоминания, почта и сообщения с управляемыми разрешениями. Эти возможности не объявляются готовыми. Заявленные функции конкурента не доказывают ни готовность нашей цели, ни отсутствие её частей у конкурента; требуется отдельная сценарная проверка. WhatsApp — последующий этап.",
        "evidence": {
          "note": "Снимок и переданные договорённости 25.10.2026; статус результата/приёмки отделён от заявления сайта. Все установки, подписки, тестовые звонки и проверки внутри мобильных приложений выполняет Сергей. Отдельной должности тестировщика конкурентов нет. Аналитик проверяет публичные источники, продукт принимает результат и обновляет тот же паспорт с источником «тест владельца», затем возвращает решение аналитику.",
          "status": "planned",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://help.vocalingo.app/en/help/articles/9323243-ai-assistant-mode-during-calls",
            "https://help.vocalingo.app/en/help/articles/0276096-how-ai-calls-work"
          ]
        }
      },
      {
        "id": "owner-manual-test",
        "title": "Задание Сергею: ручной тест — НЕ НАЧАТ",
        "value": "Ответственный: Сергей. Статус: ожидает Сергея, тест не начат; установка/аккаунт/подписка/расходы не выполнены и не разрешены этим сохранением.\nВопрос/цель: Насколько быстро и полезно появляются подсказки во время моего разговора? Как фактически меняется режим и что сохраняется после завершения?\nШаги: 1. Сергей проверяет версию, caller ID, аккаунт, баланс и цену до теста. 2. С согласным собеседником выбирает AI Assistant, задаёт контекст и сам говорит. 3. Фиксирует момент реплики и появления первой/следующих подсказок, отмечает использованные/неподходящие варианты. 4. Проверяет возможность смены режима без выдуманного ожидания; по инструкции завершает звонок и начинает отдельный в Translation только по собственному разрешению. 5. Сравнивает историю двух разных звонков и списания.\nСкриншоты и наблюдения: Скриншоты выбора режима и цены, контекста/подсказок с отметками времени, попытки переключения, истории и фактических списаний. Наблюдения о полезности — личный тест, не статистическая оценка всех пользователей.\nАккаунт/подписка: Установка/вход/верификация или аренда номера — только Сергей. Caller ID и достаточный баланс требуются по справке; необходимость подписки и сумма расхода проверяются перед тестом, сейчас неизвестны и не разрешены.\nРезультат: версия приложения/устройство/регион/языки/дата теста, выполненные шаги, наблюдения, материалы и ограничения; отдельно не выполненное. Передать P.PRODUCT; он принимает достаточность/возвращает вопрос, сохраняет новую версию этого же паспорта с источником «тест владельца» только после фактического теста, сообщает аналитику. Связь: company-action-owner-competitor-test / MKT.2.19 → PRD.1.1/1.2 → PRD.1.13 → PRD.1.7 → MKT.2.6.",
        "evidence": {
          "note": "Снимок и переданные договорённости 25.10.2026; статус результата/приёмки отделён от заявления сайта. Все установки, подписки, тестовые звонки и проверки внутри мобильных приложений выполняет Сергей. Отдельной должности тестировщика конкурентов нет. Аналитик проверяет публичные источники, продукт принимает результат и обновляет тот же паспорт с источником «тест владельца», затем возвращает решение аналитику.",
          "status": "planned",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://help.vocalingo.app/en/help/articles/9323243-ai-assistant-mode-during-calls",
            "https://help.vocalingo.app/en/help/articles/0276096-how-ai-calls-work"
          ]
        }
      }
    ],
    "revenueKind": "scenario",
    "pricingNotes": [
      {
        "id": "call-metering",
        "title": "Телефонные звонки",
        "value": "Поминутно в токенах: направление, STT, модель и TTS влияют на расчёт; оценка показывается перед звонком. Единой ставки нет.",
        "evidence": {
          "note": "Официальное заявление, не живой тест",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://help.vocalingo.app/en/help/articles/0276096-how-ai-calls-work"
          ]
        }
      },
      {
        "id": "number-verify",
        "title": "Подтверждение своего номера",
        "value": "Цена доставки SMS + 10 токенов после подтверждения; итоговая денежная стоимость неизвестна.",
        "evidence": {
          "note": "Официальное заявление, не живой тест",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://help.vocalingo.app/en/help/articles/1657246-my-numbers-verify-and-virtual-numbers"
          ]
        }
      },
      {
        "id": "number-rent",
        "title": "Аренда номера",
        "value": "Ежемесячно в токенах; точная публичная цена не опубликована в этой справке.",
        "evidence": {
          "note": "Официальное заявление, не живой тест",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://help.vocalingo.app/en/help/articles/1657246-my-numbers-verify-and-virtual-numbers"
          ]
        }
      },
      {
        "id": "channel-difference",
        "title": "Каналы покупки различаются",
        "value": "Сайт: $99/год; US App Store: $99.99/год. Пакеты также отличаются. Не смешивать цены и включённые объёмы между каналами.",
        "evidence": {
          "note": "Официальное заявление, не живой тест",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://www.vocalingo.app/en"
          ]
        }
      },
      {
        "id": "research-free-conflict",
        "title": "Бесплатный старт: расхождение источников",
        "value": "Сайт/llms.txt: 30 welcome tokens; портфолио автора: 300; обновление 04.04 также сообщало о повышении 100→300. Не выбирать одно значение как гарантированное действующее предложение — проверить экран регистрации позже.",
        "evidence": {
          "note": "Противоречащий источник: https://www.umakhan.pro/en/projects/personal/vocalingo/; история: https://feedback.vocalingo.app/en/changelog. Регистрацию не выполняли.",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://www.vocalingo.app/llms.txt"
          ]
        }
      },
      {
        "id": "research-media-fees",
        "title": "Доплаты медиа-инструментов — не тариф звонков",
        "value": "Примеры из справки: MiniMax first clone 150 tokens; Qwen минимум 5 tokens/запрос; Voice Changer около 12 tokens/мин; Mirage captions 15 tokens за начатую минуту. Видеодубляж около 3.67–7.34 tokens/сек по опциям. Расход AI Calls показывает приложение отдельно.",
        "evidence": {
          "note": "Публичные приблизительные ставки инструмента, не универсальная денежная минута телефонии; без перевода tokens в minutes.",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://help.vocalingo.app/en/articles/4600216-token-pricing-for-each-tool"
          ]
        }
      },
      {
        "id": "price-scope-20261025",
        "title": "Цены и неизвестные расходы — без смешивания каналов",
        "value": "Прежние подтверждённые предложения сайта и US App Store сохранены раздельно, включая расхождение годовой суммы $99 на сайте и $99.99 в магазине. Справка: поминутная цена зависит от направления, STT, модели и TTS; единой долларовой минуты и точной цены аренды номера нет. Нельзя смешивать цены пакетов разных каналов.",
        "evidence": {
          "note": "Точные прежние опубликованные тарифы/источники сохранены; новые расходы по тесту не измерены, неизвестное не ноль.",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://help.vocalingo.app/en/help/articles/9323243-ai-assistant-mode-during-calls",
            "https://help.vocalingo.app/en/help/articles/0276096-how-ai-calls-work"
          ]
        }
      }
    ],
    "coverageFacts": [
      {
        "id": "service-countries",
        "title": "Страны сервиса / номеров / клиентов",
        "value": null,
        "evidence": {
          "note": "Выбор страны виртуального номера зависит от текущего инвентаря. Список стран сервиса и городское присутствие клиентов не подтверждены.",
          "status": "unknown",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://help.vocalingo.app/en/help/articles/1657246-my-numbers-verify-and-virtual-numbers"
          ]
        }
      },
      {
        "id": "research-store-reach",
        "title": "Охват iOS-витрин по AppRank",
        "value": "111 стран в Available In; Top Countries: RU/KZ/GE. Это сторонние метаданные магазина, не подтверждённая география работающей телефонии или клиентской базы.",
        "evidence": {
          "note": "Дата сбора этого списка и метод Top Countries на карточке не раскрыты; не превращать список в клиентов по городам.",
          "status": "independent_estimate",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://apprank.io/vocalingo-ai-voice-translator-5817",
            "https://apprank.io/methodology"
          ]
        }
      },
      {
        "id": "research-city-evidence",
        "title": "Отзывы и география",
        "value": "На сайте есть выбранные разработчиком отзывы с географическими подписями. Подлинность и размер клиентской базы этими отзывами независимо не подтверждены; в подтверждённые города их не переносим.",
        "evidence": {
          "note": "Самопубликуемые testimonials — качественный рекламный сигнал, не статистика клиентов/спроса/удержания.",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://www.vocalingo.app/en"
          ]
        }
      }
    ],
    "revenueAssumptions": "Внешняя модель AppRank, не наш расчёт конверсии. Неизвестны точный период, погрешность, плательщики и тарифный микс; нельзя восстановить платящих или считать это бухгалтерской выручкой. Annualized=месячная оценка×12 лишь run rate."
  },
  "sources": [
    {
      "url": "https://www.vocalingo.app/en",
      "note": "Исходные сведения переданы пользователем из исследовательской сессии 24.10.2026.",
      "checkedAt": "2026-10-24"
    },
    {
      "url": "https://www.vocalingo.app/en",
      "note": "Повторно прочитан официальный публичный источник. Это проверка заявления/прайса, не живой тест продукта.",
      "checkedAt": "2026-10-25"
    },
    {
      "url": "https://apps.apple.com/us/app/vocalingo-ai-voice-translator/id6758815817",
      "note": "Исходные сведения переданы пользователем из исследовательской сессии 24.10.2026.",
      "checkedAt": "2026-10-24"
    },
    {
      "url": "https://apps.apple.com/us/app/vocalingo-ai-voice-translator/id6758815817",
      "note": "Повторно прочитан официальный публичный источник. Это проверка заявления/прайса, не живой тест продукта.",
      "checkedAt": "2026-10-25"
    },
    {
      "url": "https://help.vocalingo.app/en/help/articles/0276096-how-ai-calls-work",
      "note": "Повторно прочитана официальная справка; заявление, не live-проверка.",
      "checkedAt": "2026-10-25"
    },
    {
      "url": "https://help.vocalingo.app/en/help/articles/9323243-ai-assistant-mode-during-calls",
      "note": "Повторно прочитана официальная справка; заявление, не live-проверка.",
      "checkedAt": "2026-10-25"
    },
    {
      "url": "https://help.vocalingo.app/en/help/articles/1657246-my-numbers-verify-and-virtual-numbers",
      "note": "Повторно прочитана официальная справка; заявление, не live-проверка.",
      "checkedAt": "2026-10-25"
    },
    {
      "url": "https://help.vocalingo.app/en/help/articles/2052635-how-vocalingo-processes-your-data",
      "note": "Повторно прочитана официальная справка; заявление, не live-проверка.",
      "checkedAt": "2026-10-25"
    },
    {
      "url": "https://www.vocalingo.app/llms.txt",
      "note": "Углублённое публичное исследование. Дата данных/публикации и ограничения указаны в соответствующем факте; проверка источника не является тестом приложения.",
      "checkedAt": "2026-10-25"
    },
    {
      "url": "https://feedback.vocalingo.app/en/changelog",
      "note": "Углублённое публичное исследование. Дата данных/публикации и ограничения указаны в соответствующем факте; проверка источника не является тестом приложения.",
      "checkedAt": "2026-10-25"
    },
    {
      "url": "https://play.google.com/store/apps/details?hl=en_US&id=app.umakhan.vocalingo",
      "note": "Углублённое публичное исследование. Дата данных/публикации и ограничения указаны в соответствующем факте; проверка источника не является тестом приложения.",
      "checkedAt": "2026-10-25"
    },
    {
      "url": "https://apprank.io/vocalingo-ai-voice-translator-5817",
      "note": "Углублённое публичное исследование. Дата данных/публикации и ограничения указаны в соответствующем факте; проверка источника не является тестом приложения.",
      "checkedAt": "2026-10-25"
    },
    {
      "url": "https://apprank.io/methodology",
      "note": "Углублённое публичное исследование. Дата данных/публикации и ограничения указаны в соответствующем факте; проверка источника не является тестом приложения.",
      "checkedAt": "2026-10-25"
    },
    {
      "url": "https://www.umakhan.pro/en/projects/personal/vocalingo/",
      "note": "Углублённое публичное исследование. Дата данных/публикации и ограничения указаны в соответствующем факте; проверка источника не является тестом приложения.",
      "checkedAt": "2026-10-25"
    },
    {
      "url": "https://help.vocalingo.app/en/articles/4600216-token-pricing-for-each-tool",
      "note": "Углублённое публичное исследование. Дата данных/публикации и ограничения указаны в соответствующем факте; проверка источника не является тестом приложения.",
      "checkedAt": "2026-10-25"
    },
    {
      "url": "https://help.vocalingo.app/en/help/articles/9323243-ai-assistant-mode-during-calls",
      "note": "Публичная страница повторно прочитана Replit; не вход в приложение и не живой тест. Снимок 25.10 — из существующего материала/поручения. Дата выпуска не установлена.",
      "checkedAt": "2026-10-26"
    },
    {
      "url": "https://help.vocalingo.app/en/help/articles/0276096-how-ai-calls-work",
      "note": "Публичная страница повторно прочитана Replit; не вход в приложение и не живой тест. Снимок 25.10 — из существующего материала/поручения. Дата выпуска не установлена.",
      "checkedAt": "2026-10-26"
    }
  ],
  "website": "https://www.vocalingo.app/en",
  "appStore": "https://apps.apple.com/us/app/vocalingo-ai-voice-translator/id6758815817",
  "audience": "Люди, которые сами ведут личный/рабочий разговор и нуждаются в переводе либо подсказках по сценарию. Автономные поручения не подтверждены.",
  "research": {
    "autonomy": {
      "mode": "assist_only",
      "evidence": {
        "note": "Опубликованный режим AI Assistant предлагает текст; говорит человек. Это не утверждение об отсутствии иных функций всей платформы.",
        "status": "official_claim",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://help.vocalingo.app/en/help/articles/9323243-ai-assistant-mode-during-calls"
        ]
      }
    },
    "features": {
      "sms": {
        "note": "SMS-проверка номера не доказывает полноценный пользовательский канал SMS.",
        "status": "unknown",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://help.vocalingo.app/en/help/articles/1657246-my-numbers-verify-and-virtual-numbers"
        ]
      },
      "chat": {
        "note": "AI-чат с сообщениями и вложениями; самостоятельное выполнение телефонных поручений не следует из наличия чата.",
        "status": "official_claim",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://help.vocalingo.app/en/help/articles/2052635-how-vocalingo-processes-your-data"
        ]
      },
      "history": {
        "note": "История звонков: длительность, стоимость, режим, AI-события и запись при её наличии.",
        "status": "official_claim",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://help.vocalingo.app/en/help/articles/0276096-how-ai-calls-work"
        ]
      },
      "contacts": {
        "note": "Сохранённые контакты для исходящих звонков.",
        "status": "official_claim",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://help.vocalingo.app/en/help/articles/0276096-how-ai-calls-work"
        ]
      },
      "incoming": {
        "note": "Автономный входящий секретарь не подтверждён. Входящий звонок/перевод не равен автономному приёму.",
        "status": "unknown",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://help.vocalingo.app/en/help/articles/9323243-ai-assistant-mode-during-calls",
          "https://help.vocalingo.app/en/help/articles/0276096-how-ai-calls-work"
        ]
      },
      "live_hints": {
        "note": "Текстовый AI Assistant по контексту; говорит пользователь. Для смены режима завершить звонок. Скорость/полезность не тестировались.",
        "status": "official_claim",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://help.vocalingo.app/en/help/articles/9323243-ai-assistant-mode-during-calls",
          "https://help.vocalingo.app/en/help/articles/0276096-how-ai-calls-work"
        ]
      },
      "translation": {
        "note": "Translation либо текстовый call copilot / AI Assistant: говорит пользователь. Переключение режима требует завершить звонок. История содержит детали, режим и AI-события; запись — когда доступна. Контакты и выбор своего/виртуального номера описаны в справке.",
        "status": "official_claim",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://help.vocalingo.app/en/help/articles/9323243-ai-assistant-mode-during-calls",
          "https://help.vocalingo.app/en/help/articles/0276096-how-ai-calls-work"
        ]
      },
      "dedicated_number": {
        "note": "Свой подтверждённый или виртуальный номер для caller ID; рабочий/личный профиль разрешений не подтверждён.",
        "status": "official_claim",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://help.vocalingo.app/en/help/articles/1657246-my-numbers-verify-and-virtual-numbers"
        ]
      },
      "secretary_outgoing": {
        "note": "В AI Assistant говорит пользователь; автономный секретарь не подтверждён.",
        "status": "unknown",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://help.vocalingo.app/en/help/articles/9323243-ai-assistant-mode-during-calls",
          "https://help.vocalingo.app/en/help/articles/0276096-how-ai-calls-work"
        ]
      }
    },
    "geography": {
      "service": [],
      "customers": [],
      "phoneNumbers": []
    },
    "languages": [
      {
        "count": 100,
        "feature": "media",
        "russian": "yes",
        "spanish": "yes",
        "evidence": {
          "note": "100+ языков медиа; RU/ES представлены в демонстрации перевода. Это не языковой охват телефонных звонков.",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://www.vocalingo.app/en"
          ]
        },
        "countQualifier": "at_least"
      },
      {
        "count": 100,
        "feature": "text",
        "russian": "unknown",
        "spanish": "unknown",
        "evidence": {
          "note": "100+ для typed/dictated text. Отдельные языки интерфейса App Store не считаются доказательством конкретного инструмента.",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://apps.apple.com/us/app/vocalingo-ai-voice-translator/id6758815817"
          ]
        },
        "countQualifier": "at_least"
      },
      {
        "count": null,
        "feature": "translation",
        "russian": "unknown",
        "spanish": "unknown",
        "evidence": {
          "note": "Точное число языков телефонного перевода и поддержка RU/ES именно в звонках нуждаются в проверке. Не переносить 100+ или travel voice 80.",
          "status": "unknown",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://help.vocalingo.app/en/help/articles/0276096-how-ai-calls-work"
          ]
        }
      }
    ],
    "companySize": {
      "value": "≈1.0K по AppRank; не накопленные установки",
      "metric": "Загрузки iOS в месяц — внешняя оценка",
      "evidence": {
        "note": "Методика: доступная месячная оценка стороннего поставщика, iOS worldwide. Дата сбора/конкретный месяц не показаны; малые округлённые числа могут быть порогом отчётности. Нельзя складывать с накопительным Google Play.",
        "status": "independent_estimate",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://apprank.io/vocalingo-ai-voice-translator-5817",
          "https://apprank.io/methodology"
        ]
      }
    }
  },
  "checkedAt": "2026-10-25",
  "developer": "Umakhan PRO LLC",
  "scenarios": [
    {
      "note": "Translation либо текстовый call copilot / AI Assistant: говорит пользователь. Переключение режима требует завершить звонок. История содержит детали, режим и AI-события; запись — когда доступна. Контакты и выбор своего/виртуального номера описаны в справке.",
      "status": "official_claim",
      "scenario": "translation",
      "sourceUrls": [
        "https://help.vocalingo.app/en/help/articles/9323243-ai-assistant-mode-during-calls",
        "https://help.vocalingo.app/en/help/articles/0276096-how-ai-calls-work"
      ]
    },
    {
      "note": "В AI Assistant говорит пользователь; автономный секретарь не подтверждён.",
      "status": "unknown",
      "scenario": "secretary_outgoing",
      "sourceUrls": [
        "https://help.vocalingo.app/en/help/articles/9323243-ai-assistant-mode-during-calls",
        "https://help.vocalingo.app/en/help/articles/0276096-how-ai-calls-work"
      ]
    },
    {
      "note": "Автономный входящий секретарь не подтверждён. Входящий звонок/перевод не равен автономному приёму.",
      "status": "unknown",
      "scenario": "incoming",
      "sourceUrls": [
        "https://help.vocalingo.app/en/help/articles/9323243-ai-assistant-mode-during-calls",
        "https://help.vocalingo.app/en/help/articles/0276096-how-ai-calls-work"
      ]
    },
    {
      "note": "SMS-проверка номера не доказывает полноценный пользовательский канал SMS.",
      "status": "unknown",
      "scenario": "sms",
      "sourceUrls": [
        "https://help.vocalingo.app/en/help/articles/1657246-my-numbers-verify-and-virtual-numbers"
      ]
    },
    {
      "note": "Не подтверждено",
      "status": "unknown",
      "scenario": "email",
      "sourceUrls": []
    },
    {
      "note": "Не подтверждено",
      "status": "unknown",
      "scenario": "calendar",
      "sourceUrls": []
    }
  ],
  "limitations": "Снимок 25.10.2026: источники проверены / на согласовании. Это проверка заявлений, не живой тест. Приёмка продукта не подтверждена. Дата первого обнаружения и дата выпуска не установлены.\nАвтономный исходящий или входящий секретарь не подтверждён. Реальная задержка/полезность подсказок, затраты по конкретному сценарию и фактическое переключение на iPhone не проверены.\nРост/отток, причинность и дата появления функций не установлены этим снимком. Существующие внешние оценки установок — другие метрики, не доказательство роста или оттока.\nВсе установки, подписки, тестовые звонки и проверки внутри мобильных приложений выполняет Сергей. Отдельной должности тестировщика конкурентов нет. Аналитик проверяет публичные источники, продукт принимает результат и обновляет тот же паспорт с источником «тест владельца», затем возвращает решение аналитику.\n\nПредыдущие материалы (интерпретации не объективный рейтинг):\nИсходная исследовательская сессия — 24.10.2026. Публичные источники повторно прочитаны 25.10.2026. Наличие IAP не доказывает доступность всех покупок каждому пользователю или полный состав подписки. Живые звонки, покупки и работа функций нами не проверялись. Аватар чата, инвестиции, платящие пользователи, выручка и присутствие клиентов в городах не подтверждены.\n\nСТРАТЕГИЧЕСКИЙ ВЫВОД — наша интерпретация, не заявление разработчика. Близость к целевому TalkHint: сочетание перевода, подсказок, номера, истории и единого AI-чата. Сильная сторона — share-sheet и связность медиа/чата на трёх платформах. Отличие: подтверждено описание помощи говорящему человеку, не автономный секретарь с входящими/исходящими поручениями и контролируемыми действиями. Возможность TalkHint — проверить ценность завершённого поручения и результата, а не объявлять это уже готовым преимуществом. Признаки движения: датированные новые функции и Google Play 10K+; временного ряда аудитории/выручки нет, рост и причины успеха не доказаны. Монетизация — подписка + расходные tokens + доплаты инструментов; географическое расширение не доказано. Финансирование, регистрации, MAU/DAU, платящие, спрос по отдельным функциям и удержание не подтверждены. Одноимённый vocabulary-сервис vocalingo.com из Tracxn — другая компания, его финансирование исключено. Будущий тест: качество RU/EN/ES, задержка и перебивания именно звонка, подсказки против субтитров, incoming на iPhone, полный расход tokens/аренды номера, сохранение результата и работа напоминаний; покупки и тесты сейчас не выполнялись.",
  "verification": "manual",
  "supportResearch": {
    "crm": {
      "note": "Внутренняя CRM не раскрыта; сайт, email, телефония и helpdesk не доказывают CRM.",
      "value": null,
      "status": "unknown",
      "checkedAt": "2026-10-25",
      "sourceUrls": [
        "https://help.vocalingo.app/en"
      ]
    },
    "hours": {
      "note": "График и часовой пояс поддержки не установлены; это не утверждение об отсутствии поддержки.",
      "value": null,
      "status": "unknown",
      "checkedAt": "2026-10-25",
      "sourceUrls": [
        "https://help.vocalingo.app/en"
      ]
    },
    "channels": {
      "note": "Статья направляет в support с чеком. Главная страница https://www.vocalingo.app/en указывает info@vocalingo.app. Доска идей — не доказательство живого чата.",
      "value": "support@vocalingo.app для проблем оплаты; info@vocalingo.app для общих вопросов; публичная доска обратной связи.",
      "status": "official_claim",
      "checkedAt": "2026-10-25",
      "sourceUrls": [
        "https://help.vocalingo.app/en/articles/0977527-payment-didnt-go-through",
        "https://www.vocalingo.app/en",
        "https://vocalingo.featurebase.app"
      ]
    },
    "helpdesk": {
      "note": "Система обработки обращений не установлена. Наличие email не раскрывает helpdesk.",
      "value": null,
      "status": "unknown",
      "checkedAt": "2026-10-25",
      "sourceUrls": [
        "https://help.vocalingo.app/en"
      ]
    },
    "languages": {
      "note": "Языки интерфейса и перевода не подтверждают языки операторов поддержки.",
      "value": null,
      "status": "unknown",
      "checkedAt": "2026-10-25",
      "sourceUrls": [
        "https://help.vocalingo.app/en"
      ]
    },
    "humanAgent": {
      "note": "Порядок доступа к сотруднику и эскалации от бота публично не подтверждён.",
      "value": null,
      "status": "unknown",
      "checkedAt": "2026-10-25",
      "sourceUrls": [
        "https://help.vocalingo.app/en"
      ]
    },
    "knowledgeBase": {
      "note": "Просмотрены каталог и статья о проблемах оплаты; контакт с поддержкой не выполнялся.",
      "value": "Публичный Help Center: инструкции, платежи, звонки, устранение неполадок.",
      "status": "official_claim",
      "checkedAt": "2026-10-25",
      "sourceUrls": [
        "https://help.vocalingo.app/en"
      ]
    },
    "responseTimes": {
      "note": "На сайте есть Priority support для Premium, но точный SLA/срок ответа не указан. Приоритет — не измеренное время и не обещание 24/7.",
      "value": null,
      "status": "unknown",
      "checkedAt": "2026-10-25",
      "sourceUrls": [
        "https://www.vocalingo.app/en"
      ]
    },
    "knowledgePlatform": {
      "note": "Проверен HTML: футер с публичной ссылкой featurebase.app и маркировкой Featurebase. Это устанавливает платформу этой базы, не внутреннюю CRM и не живой чат.",
      "value": "Featurebase — явная подпись «Powered by Featurebase» в футере Help Center.",
      "status": "official_claim",
      "checkedAt": "2026-10-25",
      "sourceUrls": [
        "https://help.vocalingo.app/en"
      ]
    }
  }
}
```
