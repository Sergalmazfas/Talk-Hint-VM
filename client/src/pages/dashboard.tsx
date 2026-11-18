import { useState, useEffect } from "react";
import { useLocation } from "wouter";
import { useAuth } from "@/lib/auth";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { Phone, LogOut, Crown, Check, Webhook, Settings2 } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";

interface PhoneNumber {
  id: string;
  twilioNumber: string;
  name: string;
  type: string;
}

export default function Dashboard() {
  const [, setLocation] = useLocation();
  const { user, token, isLoading, logout } = useAuth();
  const { toast } = useToast();
  const [numbers, setNumbers] = useState<PhoneNumber[]>([]);
  const [loading, setLoading] = useState(true);
  const [showSubscribeDialog, setShowSubscribeDialog] = useState(false);
  const [webhookUrl, setWebhookUrl] = useState("");
  const [savedWebhookUrl, setSavedWebhookUrl] = useState("");
  const [savingWebhook, setSavingWebhook] = useState(false);

  useEffect(() => {
    if (!isLoading && !user) {
      setLocation("/login");
      return;
    }
    if (token) {
      fetchData();
    }
  }, [isLoading, user, token]);

  async function fetchData() {
    try {
      const numbersRes = await fetch("/api/numbers", { 
        headers: { Authorization: `Bearer ${token}` } 
      });
      
      if (numbersRes.ok) {
        const data = await numbersRes.json();
        setNumbers(data.numbers || []);
      }

      const webhookRes = await fetch("/api/settings/airatoma", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (webhookRes.ok) {
        const data = await webhookRes.json();
        setWebhookUrl(data.airatomaWebhookUrl || "");
        setSavedWebhookUrl(data.airatomaWebhookUrl || "");
      }
    } catch (error) {
      console.error("Failed to fetch data:", error);
    } finally {
      setLoading(false);
    }
  }

  async function saveWebhook() {
    setSavingWebhook(true);
    try {
      const res = await fetch("/api/settings/airatoma", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ airatomaWebhookUrl: webhookUrl.trim() }),
      });
      const data = await res.json();
      if (res.ok) {
        setWebhookUrl(data.airatomaWebhookUrl || "");
        setSavedWebhookUrl(data.airatomaWebhookUrl || "");
        toast({
          title: "Сохранено",
          description: data.airatomaWebhookUrl
            ? "Транскрипты звонков будут отправляться на ваш webhook."
            : "Персональный webhook очищен.",
        });
      } else {
        toast({
          title: "Не удалось сохранить",
          description: data.error || "Проверьте URL и попробуйте снова.",
          variant: "destructive",
        });
      }
    } catch (error) {
      toast({
        title: "Ошибка сети",
        description: "Не удалось сохранить webhook. Попробуйте снова.",
        variant: "destructive",
      });
    } finally {
      setSavingWebhook(false);
    }
  }

  const hasSubscription = user?.plan && user.plan !== "free" && user.plan !== "none";

  async function handleLogout() {
    await logout();
    setLocation("/login");
  }

  function openTalkHint(numberId?: string) {
    const url = numberId ? `/admin/app/?number=${encodeURIComponent(numberId)}` : "/admin/app/";
    window.location.href = url;
  }

  if (isLoading || loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-900">
        <div className="animate-spin w-8 h-8 border-4 border-cyan-500 border-t-transparent rounded-full" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-gray-900 via-gray-800 to-gray-900">
      <header className="border-b border-gray-700 bg-gray-900/50 backdrop-blur">
        <div className="max-w-4xl mx-auto px-4 py-4 flex items-center justify-between">
          <h1 className="text-2xl font-bold bg-gradient-to-r from-cyan-400 to-purple-500 bg-clip-text text-transparent">
            TalkHint
          </h1>
          <div className="flex items-center gap-4">
            {hasSubscription ? (
              <Badge variant="outline" className="text-green-400 border-green-600">
                Basic $15/mo
              </Badge>
            ) : (
              <Button
                size="sm"
                onClick={() => setLocation("/onboarding")}
                className="bg-gradient-to-r from-cyan-500 to-purple-600"
                data-testid="button-subscribe"
              >
                Subscribe
              </Button>
            )}
            {user?.isAdmin && (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setLocation("/diagnostics")}
                  className="border-cyan-600 text-cyan-400 hover:text-cyan-300"
                  data-testid="button-admin"
                >
                  Админ
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setLocation("/voice-lab")}
                  className="border-purple-600 text-purple-400 hover:text-purple-300"
                  data-testid="button-voice-lab"
                >
                  Voice Lab
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setLocation("/secretary-lab")}
                  className="border-teal-600 text-teal-400 hover:text-teal-300"
                  data-testid="button-secretary-lab"
                >
                  Secretary Lab
                </Button>
                {import.meta.env.DEV && <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setLocation("/chat-lab")}
                  className="border-emerald-700 text-emerald-300 hover:text-emerald-200"
                  data-testid="button-chat-lab"
                >
                  Лаборатория чата
                </Button>}
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setLocation("/project-model")}
                  className="border-teal-600 text-teal-300 hover:text-teal-200"
                  data-testid="button-project-model"
                >
                  Модель проекта
                </Button>
              </>
            )}
            <span className="text-gray-400 text-sm hidden sm:inline">{user?.email}</span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setLocation("/settings/call-profiles")}
              className="border-cyan-700 text-cyan-300 hover:bg-cyan-950/40"
              data-testid="button-call-profiles"
            >
              <Settings2 className="w-4 h-4 sm:mr-2" />
              <span className="hidden sm:inline">Профили звонков</span>
              <span className="sm:hidden">Профили</span>
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={handleLogout}
              className="text-gray-400 hover:text-white"
              data-testid="button-logout"
            >
              <LogOut className="w-5 h-5" />
            </Button>
          </div>
        </div>
      </header>

      {user?.isAdmin && (
        <nav aria-label="Administrator surfaces" className="border-b border-gray-700 bg-gray-900/70">
          <div className="mx-auto flex max-w-4xl flex-wrap gap-2 px-4 py-3">
            <Button variant="outline" size="sm" onClick={() => setLocation("/")} className="border-cyan-800 text-cyan-200 hover:bg-cyan-950/40">Cabinet</Button>
            <Button variant="outline" size="sm" onClick={() => setLocation("/diagnostics")} className="border-cyan-800 text-cyan-200 hover:bg-cyan-950/40">Diagnostics</Button>
            <Button variant="outline" size="sm" onClick={() => setLocation("/settings/call-profiles")} className="border-cyan-800 text-cyan-200 hover:bg-cyan-950/40">Call profiles</Button>
            <Button variant="outline" size="sm" onClick={() => setLocation("/voice-lab")} className="border-cyan-800 text-cyan-200 hover:bg-cyan-950/40">Voice Lab</Button>
            <Button variant="outline" size="sm" onClick={() => setLocation("/secretary-lab")} className="border-cyan-800 text-cyan-200 hover:bg-cyan-950/40">Secretary Lab</Button>
            {import.meta.env.DEV && <Button variant="outline" size="sm" onClick={() => setLocation("/chat-lab")} className="border-emerald-800 text-emerald-200 hover:bg-emerald-950/40">Лаборатория чата</Button>}
            <Button variant="outline" size="sm" onClick={() => setLocation("/project-model")} className="border-cyan-800 text-cyan-200 hover:bg-cyan-950/40">Модель проекта</Button>
            <Button variant="outline" size="sm" onClick={() => setLocation("/team")} className="border-emerald-800 text-emerald-200 hover:bg-emerald-950/40">Команда</Button>
            <Button variant="outline" size="sm" onClick={() => setLocation("/product-crew-key")} className="border-amber-800 text-amber-200 hover:bg-amber-950/40">Ключ MCP</Button>
            <Button variant="outline" size="sm" onClick={() => setLocation("/incoming-secretary")} className="border-cyan-800 text-cyan-200 hover:bg-cyan-950/40">Incoming dev</Button>
            <a href="/admin/translator-spike" className="inline-flex min-h-9 items-center rounded-md border border-gray-700 px-3 text-sm text-gray-300 hover:bg-gray-800">Translator stand</a>
            <a href="/admin/health" className="inline-flex min-h-9 items-center rounded-md border border-gray-700 px-3 text-sm text-gray-300 hover:bg-gray-800">Health</a>
            <a href="/admin/expo" className="inline-flex min-h-9 items-center rounded-md border border-gray-700 px-3 text-sm text-gray-300 hover:bg-gray-800">Expo</a>
            <a href="/admin/tutor" className="inline-flex min-h-9 items-center rounded-md border border-gray-700 px-3 text-sm text-gray-300 hover:bg-gray-800">Tutor</a>
            <a href="/admin/app/" className="inline-flex min-h-9 items-center rounded-md border border-gray-700 px-3 text-sm text-gray-300 hover:bg-gray-800">Full telephony</a>
          </div>
        </nav>
      )}

      <main className="max-w-4xl mx-auto px-4 py-8">
        <section>
          <div className="flex items-center justify-between mb-6">
            <h2 className="text-xl font-semibold text-white flex items-center gap-2">
              <Phone className="w-5 h-5 text-cyan-400" />
              My Number
            </h2>
{/* FROZEN: Add Number button hidden - Basic plan has 1 number only */}
          </div>

          {numbers.length === 0 ? (
            hasSubscription ? (
              <Card className="bg-gray-800/50 border-gray-700 border-dashed" data-testid="card-no-numbers">
                <CardContent className="py-12 text-center">
                  <Phone className="w-16 h-16 mx-auto mb-4 text-gray-600" />
                  <h3 className="text-white text-lg font-medium mb-2">Setting Up Your Number</h3>
                  <p className="text-gray-400 mb-6 max-w-sm mx-auto">
                    Your phone number is being assigned. Please refresh in a moment.
                  </p>
                </CardContent>
              </Card>
            ) : (
              <Card className="bg-gradient-to-br from-purple-900/30 to-cyan-900/30 border-purple-500/50" data-testid="card-subscribe-cta">
                <CardContent className="py-12 text-center">
                  <Crown className="w-16 h-16 mx-auto mb-4 text-purple-400" />
                  <h3 className="text-white text-lg font-medium mb-2">Subscribe to Get Your Number</h3>
                  <p className="text-gray-400 mb-6 max-w-sm mx-auto">
                    Get a personal US phone number with AI-powered call assistance
                  </p>
                  <Button
                    size="lg"
                    onClick={() => setLocation("/onboarding")}
                    className="bg-gradient-to-r from-cyan-500 to-purple-600"
                    data-testid="button-subscribe-cta"
                  >
                    Subscribe Now - $15/mo
                  </Button>
                </CardContent>
              </Card>
            )
          ) : (
            <div className="space-y-4">
              {numbers.map((number) => (
                <Card key={number.id} className="bg-gray-800/50 border-gray-700" data-testid={`card-number-${number.id}`}>
                  <CardContent className="py-6">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-white font-medium text-lg">{number.name}</p>
                        <p className="text-cyan-400 font-mono text-xl">{number.twilioNumber}</p>
                        <Badge variant="outline" className="mt-2 text-xs border-gray-600 text-gray-400">
                          {number.type === "work" ? "Work" : "Personal"}
                        </Badge>
                      </div>
                      <div className="flex gap-3">
                        <Button
                          size="lg"
                          onClick={() => openTalkHint(number.id)}
                          className="bg-green-600 hover:bg-green-700"
                          data-testid={`button-call-${number.id}`}
                        >
                          <Phone className="w-5 h-5 mr-2" />
                          Start Call
                        </Button>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              ))}

{/* FROZEN: Work Number upsell hidden for Basic plan simplification */}
            </div>
          )}
        </section>

        <section className="mt-10">
          <h2 className="text-xl font-semibold text-white flex items-center gap-2 mb-6">
            <Webhook className="w-5 h-5 text-cyan-400" />
            AirAtoma Webhook
          </h2>
          <Card className="bg-gray-800/50 border-gray-700">
            <CardContent className="py-6 space-y-3">
              <Label htmlFor="airatoma-webhook" className="text-gray-300">
                Ваш персональный webhook URL
              </Label>
              <p className="text-gray-400 text-sm">
                После каждого звонка транскрипт автоматически отправится на этот адрес.
                Оставьте поле пустым, чтобы отключить.
              </p>
              <div className="flex flex-col sm:flex-row gap-3">
                <Input
                  id="airatoma-webhook"
                  type="url"
                  placeholder="https://ваш-airatoma.example.com/api/talkhint/webhook"
                  value={webhookUrl}
                  onChange={(e) => setWebhookUrl(e.target.value)}
                  className="bg-gray-900 border-gray-600 text-white"
                  data-testid="input-airatoma-webhook"
                />
                <Button
                  onClick={saveWebhook}
                  disabled={savingWebhook}
                  className="bg-cyan-600 hover:bg-cyan-700 shrink-0"
                  data-testid="button-save-airatoma-webhook"
                >
                  {savingWebhook ? "Сохранение..." : "Сохранить"}
                </Button>
              </div>

              {webhookUrl.trim() !== savedWebhookUrl ? (
                <p className="text-amber-400 text-sm flex items-center gap-2" data-testid="status-airatoma-webhook">
                  <span className="w-2 h-2 rounded-full bg-amber-400 shrink-0" />
                  Есть несохранённые изменения — нажмите «Сохранить».
                </p>
              ) : savedWebhookUrl ? (
                <p className="text-green-400 text-sm flex items-center gap-2" data-testid="status-airatoma-webhook">
                  <Check className="w-4 h-4 shrink-0" />
                  Адрес сохранён. Транскрипты будут отправляться сюда после каждого звонка.
                </p>
              ) : (
                <p className="text-gray-500 text-sm" data-testid="status-airatoma-webhook">
                  Адрес не задан — отправка отключена.
                </p>
              )}
            </CardContent>
          </Card>
        </section>
      </main>

      <Dialog open={showSubscribeDialog} onOpenChange={setShowSubscribeDialog}>
        <DialogContent className="bg-gray-800 border-gray-700 text-white max-w-md">
          <DialogHeader>
            <div className="mx-auto w-16 h-16 rounded-full bg-gradient-to-r from-cyan-500 to-purple-600 flex items-center justify-center mb-4">
              <Crown className="w-8 h-8 text-white" />
            </div>
            <DialogTitle className="text-xl text-center">Subscribe to TalkHint</DialogTitle>
            <DialogDescription className="text-gray-400 text-center">
              Get your personal phone number and start making calls with AI assistance
            </DialogDescription>
          </DialogHeader>
          
          <div className="space-y-3 my-4">
            <div className="flex items-center gap-3 text-gray-300">
              <Check className="w-5 h-5 text-green-500" />
              <span>Personal US phone number</span>
            </div>
            <div className="flex items-center gap-3 text-gray-300">
              <Check className="w-5 h-5 text-green-500" />
              <span>AI-powered call assistance</span>
            </div>
            <div className="flex items-center gap-3 text-gray-300">
              <Check className="w-5 h-5 text-green-500" />
              <span>Real-time translations</span>
            </div>
          </div>

          <DialogFooter className="flex-col gap-2 sm:flex-col">
            <Button 
              className="w-full bg-gradient-to-r from-cyan-500 to-purple-600"
              onClick={() => setLocation("/onboarding")}
            >
              Subscribe Now - $15/mo
            </Button>
            <Button 
              variant="ghost" 
              className="w-full text-gray-400"
              onClick={() => setShowSubscribeDialog(false)}
            >
              Maybe Later
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
