using System.Text.Json.Serialization;

namespace XarChat.Backend.Features.FListApi
{
    public class ProfileInfoGalleryListItem
    {
        [JsonPropertyName("gallery_id")]
        public required int GalleryId { get; set; }

        [JsonPropertyName("name")]
        public required string Name { get; set; }

        [JsonPropertyName("count")]
        public required int Count { get; set; }
    }
}
