# Guardianly

- **ID в базе:** COMP-d48bf3c7-da39-4137-9551-5e43a93a0ff7
- **Ревизия:** v2
- **Дата снимка:** 2026-10-25
- **Разработчик:** Guardianly Inc.
- **Сайт:** https://www.guardianly.ai/
- **App Store:** https://apps.apple.com/us/app/id6747626007

## Полный снимок карточки из Dev БД (как есть, JSON)

```json
{
  "name": "Guardianly",
  "offer": {
    "numbers": "Новый US-номер на аккаунт; собственный номер через optional forwarding. Это не покупка номеров Канады или глобальная доступность.",
    "regions": "Сервис только United States; международные направления ограничены US/Canada по Terms 28.09.2025. Города/штаты клиентской базы не установлены.",
    "channels": "iPhone/iPad; только US App Store по сайту. Android/web-клиент не подтверждены.",
    "features": "Real-time scam warnings/blocking; ScamScan загруженных SMS/email/изображений; второй US-номер, обычные calls/SMS, forwarding, voicemail/transcription, summaries/action items/reminders, contact notes/history, live transcription/translation, Siri.",
    "languages": "UI 6 локализаций. Scam detection: EN/ES/ZH/JA/KO (Simplified/Traditional ZH перечислены отдельно). Число языков live translation не подтверждено; ES указан, RU не подтверждён."
  },
  "plans": [
    {
      "id": "monthly",
      "kind": "subscription",
      "name": "Guardianly Premium Monthly",
      "price": 9.99,
      "period": "month",
      "region": "US App Store",
      "currency": "USD",
      "evidence": {
        "note": "App Store перечисляет суммы; описание магазина и Terms от 28.09.2025 связывают $9.99 с месяцем и $99.99 с годом (~$8.33/мес при оплате года). Не обещание unlimited calls/SMS.",
        "status": "official_claim",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://apps.apple.com/us/app/id6747626007",
          "https://www.guardianly.ai/tos"
        ]
      },
      "overages": "Минуты/SMS и ставки превышения не опубликованы; forwarded calls могут оплачиватьcя мобильному оператору",
      "sourceUrl": "https://apps.apple.com/us/app/id6747626007",
      "includedSms": "Количество не подтверждено",
      "limitations": "Проверить доступность и полные условия покупки в приложении; не считать неизвестные объёмы нулевыми",
      "includedCredits": "Не подтверждено",
      "includedMinutes": "Количество не подтверждено; нет доказанного перевода единиц в минуты",
      "includedNumbers": "Новый US-номер на аккаунт по Terms; стоимость дополнительных номеров не подтверждена",
      "purchaseChannel": "US App Store"
    },
    {
      "id": "annual",
      "kind": "subscription",
      "name": "Guardianly Premium Annual",
      "price": 99.99,
      "period": "year",
      "region": "US App Store",
      "currency": "USD",
      "evidence": {
        "note": "App Store перечисляет суммы; описание магазина и Terms от 28.09.2025 связывают $9.99 с месяцем и $99.99 с годом (~$8.33/мес при оплате года). Не обещание unlimited calls/SMS.",
        "status": "official_claim",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://apps.apple.com/us/app/id6747626007",
          "https://www.guardianly.ai/tos"
        ]
      },
      "overages": "Минуты/SMS и ставки превышения не опубликованы; forwarded calls могут оплачиватьcя мобильному оператору",
      "sourceUrl": "https://apps.apple.com/us/app/id6747626007",
      "includedSms": "Количество не подтверждено",
      "limitations": "Проверить доступность и полные условия покупки в приложении; не считать неизвестные объёмы нулевыми",
      "includedCredits": "Не подтверждено",
      "includedMinutes": "Количество не подтверждено; нет доказанного перевода единиц в минуты",
      "includedNumbers": "Новый US-номер на аккаунт по Terms; стоимость дополнительных номеров не подтверждена",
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
            "https://www.guardianly.ai/"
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
            "https://www.guardianly.ai/"
          ]
        }
      },
      "revenue": {
        "value": "AppRank iOS: ≈$1.0K/мес; $12K annualized только ×12 run rate, не измеренный год.",
        "evidence": {
          "note": "Не официальная отчётность. Нет точного месяца сбора/погрешности; распределение отзывов противоречит среднему рейтингу — осторожность с качеством агрегатора. Платящие и ARPU из этого не выводятся.",
          "status": "independent_estimate",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://apprank.io/ios/6747626007",
            "https://apprank.io/methodology"
          ]
        }
      },
      "downloads": {
        "value": "AppRank iOS: ≈1.0K downloads/month; точный месяц/дата сбора не показаны. Официального накопительного счётчика нет.",
        "evidence": {
          "note": "Внешняя legacy-оценка, малое округлённое число может быть порогом. Apple 10 ratings ≠ 10 пользователей/скачиваний; Android-счётчика для этого продукта не найдено.",
          "status": "independent_estimate",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://apprank.io/ios/6747626007",
            "https://apprank.io/methodology"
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
            "https://www.guardianly.ai/"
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
            "https://www.guardianly.ai/"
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
            "https://www.guardianly.ai/"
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
            "https://www.guardianly.ai/"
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
            "https://www.guardianly.ai/"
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
            "https://www.guardianly.ai/"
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
            "https://www.guardianly.ai/"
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
          "note": "Прямо раскрыты VoIP calling/SMS infrastructure и voicemail на Twilio; не наш тест.",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://www.guardianly.ai/tos"
          ]
        },
        "provider": "Twilio (также возможны другие неназванные провайдеры)"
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
            "https://www.guardianly.ai/privacy"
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
            "https://www.guardianly.ai/privacy"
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
            "https://www.guardianly.ai/privacy"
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
            "https://www.guardianly.ai/privacy"
          ]
        },
        "provider": null
      },
      {
        "id": "call-analysis",
        "tool": "Call analysis, scam detection, summaries/action items",
        "layer": "llm",
        "scope": "live_call",
        "evidence": {
          "note": "В privacy 28.09.2025 audio/transcripts направляются этим AI services. Это анализ звонка, не доказательство модели автономного голосового секретаря или STT/TTS поставщиков.",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://www.guardianly.ai/privacy"
          ]
        },
        "provider": "OpenAI; Google AI — точные модели не названы"
      },
      {
        "id": "scamscan-ai",
        "tool": "ScamScan uploaded image/text",
        "layer": "llm",
        "scope": "file_tool",
        "evidence": {
          "note": "Область — загруженные файлы/текст для проверки мошенничества; не почтовая интеграция.",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://www.guardianly.ai/privacy"
          ]
        },
        "provider": "Google AI; OpenAI"
      },
      {
        "id": "cloud",
        "tool": "Backend/ScamScan storage",
        "layer": "technology",
        "scope": "platform",
        "evidence": {
          "note": "Call content/SMS content локально, metadata/contacts/settings и ScamScan backend. Local storage не значит отсутствие cloud-AI обработки звонка.",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://www.guardianly.ai/privacy"
          ]
        },
        "provider": "Google Cloud Platform; Google Cloud Storage"
      },
      {
        "id": "operational-email",
        "tool": "Письма самого сервиса",
        "layer": "technology",
        "scope": "platform",
        "evidence": {
          "note": "Операционные письма и системные интеграции, не управление почтовым ящиком пользователя. Ошибочный скопированный Apple-параграф в privacy не используем как доказательство Apple AI моделей.",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://www.guardianly.ai/privacy"
          ]
        },
        "provider": "SendGrid (Twilio); Apple APNs/PushKit/subscriptions"
      }
    ],
    "offerFacts": [
      {
        "id": "full-offer",
        "title": "Полное предложение",
        "value": "Живой anti-scam анализ с визуальными/аудио-предупреждениями, blocking/unknown-only filtering; ScamScan загружаемого текста/изображений; собственный второй US-номер, SMS с opt-out/consent; forwarding главного номера, voicemail; полные transcripts/summary, notes, reminders и action items по контакту, Siri и notifications.",
        "evidence": {
          "note": "Privacy/TOS датированы 28.09.2025. Авто-блокировка мошенника или voicemail не доказывают разговор автономного секретаря.",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://apps.apple.com/us/app/id6747626007"
          ]
        }
      },
      {
        "id": "languages-scope",
        "title": "Языки по функциям",
        "value": "6 UI-локализаций; scam detection EN/ES/Chinese (Simplified & Traditional)/JA/KO. Terms называют EN/ES/JA/KO/ZH для multi-language/translation. App Store «any language» без списка не подтверждает RU или неограниченное число телефонных языков.",
        "evidence": {
          "note": "Разные функции/locale и язык не складываются в единый охват; качества перевода не тестировали.",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://apps.apple.com/us/app/id6747626007"
          ]
        }
      },
      {
        "id": "avatar-boundary",
        "title": "Чат и аватар",
        "value": "Privacy описывает ScamScan conversations/messages/analysis, но не универсальную помощницу с поручениями. Аватар-персонаж, визуальный образ, animation/3D/customization/voice-link/lipsync не подтверждены.",
        "evidence": {
          "note": "Иконка, градиент и скриншоты предупреждений не доказательство живого аватара.",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://www.guardianly.ai/privacy"
          ]
        }
      },
      {
        "id": "development",
        "title": "Датированное развитие",
        "value": "02.09.2025 v1.1.7 — SMS enabled; 2025–2026 регулярные fixes; 03.03.2026 v1.4.0 и 17.06 v1.4.3 — generic improvements. Подробностей новых функций эти записи не дают.",
        "evidence": {
          "note": "Не выводим рост пользователей, спрос или будущую международную экспансию из частоты обновлений.",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://apps.apple.com/us/app/id6747626007"
          ]
        }
      }
    ],
    "revenueKind": "scenario",
    "pricingNotes": [
      {
        "id": "limits-trial",
        "title": "Trial, ScamScan и дополнительные платежи",
        "value": "14-day free trial, описание магазина говорит no credit card required; проверить фактический Apple-flow позже. ScamScan: 30 free checks/мес; сайт говорит unlimited для подписчиков, Terms — unlimited OR higher limits по tier и ограничения abuse. Unlimited history/summaries не значит unlimited minutes. Возможна оплата переадресации своему оператору.",
        "evidence": {
          "note": "Периоды/суммы US USD подтверждены публично; минуты, SMS, дополнительные номера и overages неизвестны, не нулевые. Регистраций не делали.",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://www.guardianly.ai/tos"
          ]
        }
      }
    ],
    "coverageFacts": [
      {
        "id": "coverage",
        "title": "Четыре разные географии",
        "value": "Сервис: US only. Выдаваемый номер: US. Направления звонков: US/Canada only, прочие по Terms не поддерживаются. Клиенты: независимой разбивки по стране/штату/городу нет; отзывы и адрес юрлица не доказательство клиентского присутствия.",
        "evidence": {
          "note": "Официальные ограничения от 28.09.2025, проверены 25.10.2026; маркетинговое multilingual не означает глобальную телефонию.",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://www.guardianly.ai/tos"
          ]
        }
      }
    ],
    "revenueAssumptions": "Модель стороннего агрегатора по iOS; неизвестны период, точность, плательщики и тарифный микс. Никакой downloads×subscription или произвольной конверсии не применено."
  },
  "sources": [
    {
      "url": "https://www.guardianly.ai/",
      "note": "Публичное исследование; даты/статусы и ограничения приведены у фактов. Финансирование и численность аудитории не признаны нулевыми.",
      "checkedAt": "2026-10-25"
    },
    {
      "url": "https://apps.apple.com/us/app/id6747626007",
      "note": "Публичное исследование; даты/статусы и ограничения приведены у фактов. Финансирование и численность аудитории не признаны нулевыми.",
      "checkedAt": "2026-10-25"
    },
    {
      "url": "https://www.guardianly.ai/privacy",
      "note": "Публичное исследование; даты/статусы и ограничения приведены у фактов. Финансирование и численность аудитории не признаны нулевыми.",
      "checkedAt": "2026-10-25"
    },
    {
      "url": "https://www.guardianly.ai/tos",
      "note": "Публичное исследование; даты/статусы и ограничения приведены у фактов. Финансирование и численность аудитории не признаны нулевыми.",
      "checkedAt": "2026-10-25"
    },
    {
      "url": "https://apprank.io/ios/6747626007",
      "note": "Публичное исследование; даты/статусы и ограничения приведены у фактов. Финансирование и численность аудитории не признаны нулевыми.",
      "checkedAt": "2026-10-25"
    },
    {
      "url": "https://apprank.io/methodology",
      "note": "Публичное исследование; даты/статусы и ограничения приведены у фактов. Финансирование и численность аудитории не признаны нулевыми.",
      "checkedAt": "2026-10-25"
    }
  ],
  "website": "https://www.guardianly.ai/",
  "appStore": "https://apps.apple.com/us/app/id6747626007",
  "audience": "По позиционированию: защита пожилых/семей от мошенничества, специалисты, иммигранты и малый бизнес; второй номер и организация общения.",
  "research": {
    "autonomy": {
      "mode": "assist_only",
      "evidence": {
        "note": "Пользователь общается; AI предупреждает и делает summaries/follow-ups. Выполнение самостоятельных исходящих поручений/входящий приём не подтверждены.",
        "status": "official_claim",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://apps.apple.com/us/app/id6747626007"
        ]
      }
    },
    "features": {
      "sms": {
        "note": "Отправка/приём через Guardianly US-номер; история и consent/opt-out tracking.",
        "status": "official_claim",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://www.guardianly.ai/"
        ]
      },
      "chat": {
        "note": "Не подтверждено: screening/voicemail не автономный секретарь; scam alerts не generated reply hints; ScamScan загруженного email не почтовая интеграция; reminders не внешний календарь.",
        "status": "unknown",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://www.guardianly.ai/"
        ]
      },
      "email": {
        "note": "Не подтверждено: screening/voicemail не автономный секретарь; scam alerts не generated reply hints; ScamScan загруженного email не почтовая интеграция; reminders не внешний календарь.",
        "status": "unknown",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://www.guardianly.ai/"
        ]
      },
      "history": {
        "note": "Единая timeline звонков/messages/reminders; transcript/summary/action items хранятся локально по privacy; voicemail отдельно Twilio.",
        "status": "official_claim",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://www.guardianly.ai/privacy"
        ]
      },
      "calendar": {
        "note": "Не подтверждено: screening/voicemail не автономный секретарь; scam alerts не generated reply hints; ScamScan загруженного email не почтовая интеграция; reminders не внешний календарь.",
        "status": "unknown",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://www.guardianly.ai/"
        ]
      },
      "contacts": {
        "note": "Contact management, caller matching, notes к контакту и opt-in sync.",
        "status": "official_claim",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://www.guardianly.ai/privacy"
        ]
      },
      "incoming": {
        "note": "Не подтверждено: screening/voicemail не автономный секретарь; scam alerts не generated reply hints; ScamScan загруженного email не почтовая интеграция; reminders не внешний календарь.",
        "status": "unknown",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://www.guardianly.ai/"
        ]
      },
      "live_hints": {
        "note": "Не подтверждено: screening/voicemail не автономный секретарь; scam alerts не generated reply hints; ScamScan загруженного email не почтовая интеграция; reminders не внешний календарь.",
        "status": "unknown",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://www.guardianly.ai/"
        ]
      },
      "translation": {
        "note": "Real-time call transcription/translation официально заявлены. Точный набор языков и голосовая двусторонняя озвучка отдельно не проверены.",
        "status": "official_claim",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://www.guardianly.ai/"
        ]
      },
      "dedicated_number": {
        "note": "Новая US-линия с calls/SMS и разделением work/personal.",
        "status": "official_claim",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://www.guardianly.ai/"
        ]
      },
      "secretary_outgoing": {
        "note": "Не подтверждено: screening/voicemail не автономный секретарь; scam alerts не generated reply hints; ScamScan загруженного email не почтовая интеграция; reminders не внешний календарь.",
        "status": "unknown",
        "checkedAt": "2026-10-25",
        "sourceUrls": [
          "https://www.guardianly.ai/"
        ]
      }
    },
    "geography": {
      "service": [
        {
          "region": "United States",
          "evidence": {
            "note": "Сервис только US, часть возможностей может быть ограничена внутри US; дата Terms 28.09.2025.",
            "status": "official_claim",
            "checkedAt": "2026-10-25",
            "sourceUrls": [
              "https://www.guardianly.ai/tos"
            ]
          }
        }
      ],
      "customers": [],
      "phoneNumbers": [
        {
          "region": "United States",
          "evidence": {
            "note": "Один новый US-номер при регистрации; не обещание номеров Canada.",
            "status": "official_claim",
            "checkedAt": "2026-10-25",
            "sourceUrls": [
              "https://www.guardianly.ai/tos"
            ]
          }
        }
      ]
    },
    "languages": [
      {
        "count": null,
        "feature": "translation",
        "russian": "unknown",
        "spanish": "yes",
        "evidence": {
          "note": "Terms: real-time translation/multi-language EN/ES/JA/KO/ZH; это не доказанный полный список телефонных языков. Число UI 6 не переносится на эту функцию.",
          "status": "official_claim",
          "checkedAt": "2026-10-25",
          "sourceUrls": [
            "https://www.guardianly.ai/tos"
          ]
        }
      }
    ],
    "companySize": null
  },
  "checkedAt": "2026-10-25",
  "developer": "Guardianly Inc.",
  "scenarios": [
    {
      "note": "Real-time call transcription/translation официально заявлены. Точный набор языков и голосовая двусторонняя озвучка отдельно не проверены.",
      "status": "official_claim",
      "scenario": "translation",
      "sourceUrls": [
        "https://www.guardianly.ai/"
      ]
    },
    {
      "note": "Не подтверждено: screening/voicemail не автономный секретарь; scam alerts не generated reply hints; ScamScan загруженного email не почтовая интеграция; reminders не внешний календарь.",
      "status": "unknown",
      "scenario": "secretary_outgoing",
      "sourceUrls": [
        "https://www.guardianly.ai/"
      ]
    },
    {
      "note": "Не подтверждено: screening/voicemail не автономный секретарь; scam alerts не generated reply hints; ScamScan загруженного email не почтовая интеграция; reminders не внешний календарь.",
      "status": "unknown",
      "scenario": "incoming",
      "sourceUrls": [
        "https://www.guardianly.ai/"
      ]
    },
    {
      "note": "Отправка/приём через Guardianly US-номер; история и consent/opt-out tracking.",
      "status": "official_claim",
      "scenario": "sms",
      "sourceUrls": [
        "https://www.guardianly.ai/"
      ]
    },
    {
      "note": "Не подтверждено: screening/voicemail не автономный секретарь; scam alerts не generated reply hints; ScamScan загруженного email не почтовая интеграция; reminders не внешний календарь.",
      "status": "unknown",
      "scenario": "email",
      "sourceUrls": [
        "https://www.guardianly.ai/"
      ]
    },
    {
      "note": "Не подтверждено: screening/voicemail не автономный секретарь; scam alerts не generated reply hints; ScamScan загруженного email не почтовая интеграция; reminders не внешний календарь.",
      "status": "unknown",
      "scenario": "calendar",
      "sourceUrls": [
        "https://www.guardianly.ai/"
      ]
    }
  ],
  "limitations": "СТРАТЕГИЧЕСКИЙ ВЫВОД — наша интерпретация. Близость к целевому TalkHint — разделение work/personal, contact timeline, SMS, итоги/напоминания и языковая поддержка. Сильный отличительный фокус — scam protection семьи/пожилых, не самостоятельное выполнение голосовых поручений. Ценность истории/next actions можно сравнивать сценарно; преимущество TalkHint нельзя объявлять без одинакового теста. Из пяти это наиболее явно ограниченное US-only предложение, звонки лишь US/Canada; географического роста не доказано. Premium месяц/год и freemium ScamScan — понятная схема, но включённый расход звонков/SMS требует экрана покупки. 10 рейтингов и приблизительные AppRank $1K/1K не доказывают маленькую/большую активную базу или успех. Зарегистрированные/активные/платящие, спрос по функциям и удержание неизвестны; краткие отзывы — лишь качественные сигналы пользы summaries/scam notice. Официальных объявлений инвесторов/раундов не найдено; lead-directory пишет unfunded без первичного подтверждения, не сохраняем как $0. Privacy раскрывает Twilio/OpenAI/Google, но не точные STT/TTS/live MT; облачная обработка не равна локальному AI. Будущий тест: US-регистрация, second number/forwarding/SMS, реальная форма перевода/ES и RU, local-history при переустановке, ошибочные scam flags, расход/14-day trial. Сейчас регистрации, покупки и звонки не выполнялись.",
  "verification": "manual",
  "supportResearch": {
    "crm": {
      "note": "Внутренняя CRM не раскрыта; сайт, email, телефония и helpdesk не доказывают CRM.",
      "value": null,
      "status": "unknown",
      "checkedAt": "2026-10-25",
      "sourceUrls": [
        "https://www.guardianly.ai/privacy"
      ]
    },
    "hours": {
      "note": "График и часовой пояс поддержки не установлены; это не утверждение об отсутствии поддержки.",
      "value": null,
      "status": "unknown",
      "checkedAt": "2026-10-25",
      "sourceUrls": [
        "https://www.guardianly.ai/privacy"
      ]
    },
    "channels": {
      "note": "Privacy Policy явно называет email для technical support. Просмотрена форма https://www.guardianly.ai/contact; отправки не было.",
      "value": "support@guardianly.ai — техническая поддержка и вопросы данных; отдельная веб-форма Contact.",
      "status": "official_claim",
      "checkedAt": "2026-10-25",
      "sourceUrls": [
        "https://www.guardianly.ai/privacy",
        "https://www.guardianly.ai/contact"
      ]
    },
    "helpdesk": {
      "note": "Policy раскрывает SendGrid для email communications and support messaging. SendGrid — email-транспорт, не подтверждение полноценного helpdesk, базы знаний или CRM.",
      "value": null,
      "status": "unknown",
      "checkedAt": "2026-10-25",
      "sourceUrls": [
        "https://www.guardianly.ai/privacy"
      ]
    },
    "languages": {
      "note": "Языки интерфейса и перевода не подтверждают языки операторов поддержки.",
      "value": null,
      "status": "unknown",
      "checkedAt": "2026-10-25",
      "sourceUrls": [
        "https://www.guardianly.ai/privacy"
      ]
    },
    "humanAgent": {
      "note": "Порядок доступа к сотруднику и эскалации от бота публично не подтверждён.",
      "value": null,
      "status": "unknown",
      "checkedAt": "2026-10-25",
      "sourceUrls": [
        "https://www.guardianly.ai/privacy"
      ]
    },
    "knowledgeBase": {
      "note": "Наличие отдельной базы помощи не установлено.",
      "value": null,
      "status": "unknown",
      "checkedAt": "2026-10-25",
      "sourceUrls": [
        "https://www.guardianly.ai/privacy"
      ]
    },
    "responseTimes": {
      "note": "Публичный гарантированный срок ответа для этого приложения не найден.",
      "value": null,
      "status": "unknown",
      "checkedAt": "2026-10-25",
      "sourceUrls": [
        "https://www.guardianly.ai/privacy"
      ]
    },
    "knowledgePlatform": {
      "note": "Поставщик базы знаний не установлен.",
      "value": null,
      "status": "unknown",
      "checkedAt": "2026-10-25",
      "sourceUrls": [
        "https://www.guardianly.ai/privacy"
      ]
    }
  }
}
```
