import { chatIpcContracts } from "../../shared/ipcChatContracts";
import type { IpcContext } from "./context";
import { trustedHandleContract } from "./trustedIpc";

export function registerChatIpc(context: IpcContext) {
  const service = () => {
    if (!context.chat) throw new Error("지금은 채팅을 사용할 수 없습니다.");
    return context.chat;
  };
  trustedHandleContract(context, chatIpcContracts.listChats, () =>
    service().list(),
  );
  trustedHandleContract(
    context,
    chatIpcContracts.createChat,
    (_event, runtime?: "codex" | "claude" | "grok") =>
      service().create(runtime),
  );
  trustedHandleContract(
    context,
    chatIpcContracts.readChat,
    (_event, id: string, before?: number) => service().read(id, before),
  );
  trustedHandleContract(context, chatIpcContracts.deleteChat, (_event, id) =>
    service().delete(id),
  );
  trustedHandleContract(context, chatIpcContracts.sendChat, (_event, request) =>
    service().send(request),
  );
  trustedHandleContract(context, chatIpcContracts.stopChat, (_event, id) =>
    service().stop(id),
  );
  trustedHandleContract(context, chatIpcContracts.compactChat, (_event, id) =>
    service().compact(id),
  );
  trustedHandleContract(
    context,
    chatIpcContracts.answerChat,
    (_event, id, question, answers) => service().answer(id, question, answers),
  );
  trustedHandleContract(
    context,
    chatIpcContracts.attachChatImage,
    (_event, id, name, data) => service().attachImage(id, name, data),
  );
  trustedHandleContract(
    context,
    chatIpcContracts.readChatImage,
    (_event, id: string, image: string, preview?: boolean) =>
      service().image(id, image, preview),
  );
}
